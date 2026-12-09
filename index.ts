import type { PluginAPI } from "@ampcode/plugin"

import { parseCiteReportInput, writeCiteReport } from "./lib/cite-report.ts"
import { EUROPE_PMC_SECTIONS, fetchEuropePmcFulltext, parseEuropePmcInput } from "./lib/europe-pmc.ts"
import { parseLiteratureInput, searchLiterature } from "./lib/literature-search.ts"
import { parsePubmedInput, searchPubmed } from "./lib/pubmed.ts"
import { parseZoteroInput, searchZotero } from "./lib/zotero.ts"

export const description = "Searches PubMed and Zotero and bundles a guided literature-research workflow with verified citations and structured synthesis."

function jsonResult(value: unknown): string {
	return JSON.stringify(value, null, 2)
}

const pubmedInputSchema = {
	type: "object" as const,
	properties: {
		query: { type: "string", description: "PubMed query string, including field tags such as [tiab], [mh], or [pt] when appropriate." },
		max_results: { type: "number", description: "Maximum results to return. Default 20, maximum 200." },
		date_from: { type: "string", description: "Publication start date as YYYY/MM/DD." },
		date_to: { type: "string", description: "Publication end date as YYYY/MM/DD." },
		publication_types: { type: "array", items: { type: "string" }, description: "PubMed publication types to combine with OR." },
		fetch_abstracts: { type: "boolean", description: "Whether to fetch abstracts and full metadata. Default true." },
		sort: { type: "string", enum: ["relevance", "pub_date", "first_author"], description: "PubMed sort order. Default relevance." },
		api_key: { type: "string", description: "Environment variable name containing an NCBI API key. Defaults to NCBI_API_KEY." },
	},
	required: ["query"],
}

const literatureInputSchema = {
	type: "object" as const,
	properties: {
		pubmed_query: { type: "string", description: "PubMed-ready query using MeSH [mh], title/abstract [tiab], publication type [pt], substance [nm], and Boolean logic." },
		max_results: { type: "number", description: "Maximum PubMed results to return. Default 20, maximum 200." },
		date_from: { type: "string", description: "PubMed publication start date as YYYY/MM/DD." },
		date_to: { type: "string", description: "PubMed publication end date as YYYY/MM/DD." },
		publication_types: { type: "array", items: { type: "string" }, description: "PubMed publication types to combine with OR." },
		fetch_abstracts: { type: "boolean", description: "Whether PubMed should fetch abstracts and full metadata. Default true." },
	},
	required: ["pubmed_query"],
}

const zoteroInputSchema = {
	type: "object" as const,
	properties: {
		query: { type: "string", description: "Quick-search query for the Zotero library." },
		max_results: { type: "number", description: "Maximum results to return. Default 25, maximum 100." },
		qmode: { type: "string", enum: ["everything", "titleCreatorYear"], description: "Zotero quick-search mode. Default everything." },
		item_type: { type: "string", description: "Optional Zotero item type filter, e.g. journalArticle." },
		api_key: { type: "string", description: "Environment variable name containing a Zotero API key. Defaults to ZOTERO_API_KEY." },
	},
	required: ["query"],
}

const europePmcInputSchema = {
	type: "object" as const,
	properties: {
		identifier: {
			type: "string",
			description: "Canonical DOI (including DOI: or doi.org forms), numeric PMID (including PMID:), or PMCID (PMC... or PMCID:PMC...).",
		},
		sections: {
			type: "array",
			items: { type: "string", enum: EUROPE_PMC_SECTIONS },
			description: "Scientific body sections to excerpt. Defaults to introduction, methods, results, discussion, and conclusion.",
		},
		max_chars: { type: "integer", description: "Maximum excerpt characters to return. Default 18000, hard maximum 24000." },
	},
	required: ["identifier"],
}

const reportPaperSchema = {
	type: "object",
	description: "A paper record. Search results fit as they are; unknown fields are kept.",
	properties: {
		pmid: { type: ["string", "number"] },
		pmcid: { type: "string" },
		doi: { type: "string" },
		title: { type: "string" },
		abstract: { type: "string" },
		authors: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] },
		year: { type: ["integer", "string"] },
		publication_date: { type: "string", description: "Used for the year when year is absent." },
		publication_types: { type: "array", items: { type: "string" } },
		in_zotero: { type: "boolean" },
		is_preprint: { type: "boolean" },
		evidence_source: {
			type: "string",
			description:
				'Required for every paper when full_text_requested is true, e.g. "Europe PMC OA full-text excerpt" or "PubMed abstract (fallback)".',
		},
	},
	additionalProperties: true,
}

const experimentSchema = {
	type: "object",
	properties: {
		pmid: { type: ["string", "number"] },
		doi: { type: "string" },
		title: { type: "string" },
		authors: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] },
		publication_date: { type: "string" },
		experiment_type: { type: "string", description: "in_vitro, in_vivo, both, or unclassified." },
		cell_lines: { type: "string" },
		assays: { type: "string" },
		in_vitro_findings: { type: "string" },
		animal_models: { type: "string" },
		endpoints: { type: "string" },
		in_vivo_findings: { type: "string" },
		key_findings: { type: "string" },
	},
	required: [
		"pmid",
		"doi",
		"title",
		"authors",
		"publication_date",
		"experiment_type",
		"cell_lines",
		"assays",
		"in_vitro_findings",
		"animal_models",
		"endpoints",
		"in_vivo_findings",
		"key_findings",
	],
	additionalProperties: false,
}

const citeReportInputSchema = {
	type: "object" as const,
	properties: {
		output_dir: {
			type: "string",
			description: "Review folder to write the report files to. Created if missing; relative paths resolve from the workspace root.",
		},
		papers: { type: "array", items: reportPaperSchema, description: "Screened papers in report order. Give papers or papers_path, not both." },
		papers_path: {
			type: "string",
			description: "JSON file holding the papers: an array, or an object with a papers array such as a saved search_results.json.",
		},
		topic: { type: "string", description: "Review topic for the narrative heading." },
		mode: {
			type: "string",
			enum: ["general", "preclinical"],
			description: "general (default) or preclinical, which adds experiment columns and experiment_extraction.csv.",
		},
		experiments: {
			type: "array",
			items: experimentSchema,
			description: "Curated preclinical experiment records, matched to papers by PMID, then DOI. Omit to extract them from titles and abstracts.",
		},
		full_text_requested: { type: "boolean", description: "Adds the Evidence Source column; every paper must then carry evidence_source." },
	},
	required: ["output_dir"],
}

export default async function ampCitePlugin(amp: PluginAPI) {
	amp.registerTool({
		name: "literature_search",
		description:
			"Run a literature workflow search against PubMed using a PubMed-ready query. If ZOTERO_API_KEY is set, read-only Zotero ownership flags are added to PubMed candidates.",
		inputSchema: literatureInputSchema,
		async execute(input, ctx) {
			return jsonResult(await searchLiterature(parseLiteratureInput(input), ctx?.signal))
		},
	})

	amp.registerTool({
		name: "pubmed_search",
		description: "Search PubMed with typed parameters and return paper metadata, including abstracts when requested.",
		inputSchema: pubmedInputSchema,
		async execute(input, ctx) {
			return jsonResult(await searchPubmed(parsePubmedInput(input), ctx?.signal))
		},
	})

	amp.registerTool({
		name: "zotero_search",
		description: "Search a Zotero library read-only by keyword and return metadata for papers already in the library.",
		inputSchema: zoteroInputSchema,
		async execute(input, ctx) {
			return jsonResult(await searchZotero(parseZoteroInput(input), ctx?.signal))
		},
	})

	amp.registerTool({
		name: "europe_pmc_fulltext",
		description: "Retrieve bounded scientific section excerpts from the legal Open Access JATS full text of one exactly identified Europe PMC paper.",
		inputSchema: europePmcInputSchema,
		async execute(input, ctx) {
			return jsonResult(await fetchEuropePmcFulltext(parseEuropePmcInput(input), ctx?.signal))
		},
	})

	amp.registerTool({
		name: "cite_report",
		description:
			"Write the literature report for screened papers to a review folder: narrative summary (literature_report.md), per-paper summary table (Markdown and paper_summary_table.csv), analysis_object.json and, in preclinical mode, experiment_extraction.csv. Writes local files only; never reaches the network.",
		inputSchema: citeReportInputSchema,
		async execute(input, ctx) {
			const root = amp.system?.workspaceRoot
			const baseDir = root ? amp.helpers.filePathFromURI(root) : process.cwd()
			return jsonResult(await writeCiteReport(parseCiteReportInput(input), baseDir, ctx?.signal))
		},
	})

	await amp.registerSkill({ path: "skills/researching-literature" })
	amp.logger.log("amp-cite plugin registered researching-literature and its literature search tools")
}
