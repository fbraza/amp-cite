import type { PluginAPI } from "@ampcode/plugin"

import { parseCiteReportInput, writeCiteReport } from "./lib/cite-report.ts"
import { writeLiteraturePane } from "./lib/literature-pane.ts"
import { listLiteratureReviews, recordLiteratureReview } from "./lib/report/review.ts"
import { EUROPE_PMC_SECTIONS, fetchEuropePmcFulltext, parseEuropePmcInput } from "./lib/europe-pmc.ts"
import { parseLiteratureInput, searchLiterature } from "./lib/literature-search.ts"
import { parsePubmedInput, searchPubmed } from "./lib/pubmed.ts"
import { parseZoteroInput, searchZotero } from "./lib/zotero.ts"

export const description = "Searches PubMed and Zotero and bundles a guided literature-research workflow with verified citations and structured synthesis."

/** Where relative paths resolve from: the workspace root, else the current directory. */
function workspaceRoot(amp: PluginAPI): string {
	const root = amp.system?.workspaceRoot
	return root ? amp.helpers.filePathFromURI(root) : process.cwd()
}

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
		review_name: {
			type: "string",
			description:
				"3 to 7 lowercase words joined by underscores that sum up the search, such as nlrp3_inhibition_alzheimers_mouse_models. The files go to <base_dir>/literature_review/<review_name>/outputs/ with a review.json beside them; the same name updates the same review.",
		},
		base_dir: {
			type: "string",
			description: "Project folder that holds literature_review/ (default: the workspace root; relative paths resolve from it).",
		},
		queries: { type: "array", items: { type: "string" }, description: "The PubMed queries behind the review, kept in review.json." },
		output_dir: {
			type: "string",
			description: "Deprecated: use review_name. A folder to write the report files to, with no review.json.",
		},
		papers: { type: "array", items: reportPaperSchema, description: "Screened papers in report order. Give papers or papers_path, not both." },
		papers_path: {
			type: "string",
			description: "JSON file holding the papers: an array, or an object with a papers array such as a saved search_results.json.",
		},
		topic: { type: "string", description: "Review topic for the narrative heading." },
		synthesis_markdown: {
			type: "string",
			description:
				"The review itself, written by you from the abstracts or excerpts you read: Markdown with numbered citations [1, 2] that match the table's # column; where studies agree and contradict each other, what is untested, hypotheses. It becomes literature_report.md, followed by the generated summary and per-paper table as an appendix. Without it the report is only the generated counts and the table.",
		},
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
}

const baseDirProperty = {
	type: "string",
	description: "Project folder to search for literature_review/ folders, at any depth (default: the workspace root; relative paths resolve from it).",
}

const literatureReviewsInputSchema = {
	type: "object" as const,
	properties: {
		base_dir: baseDirProperty,
		unsynced: { type: "boolean", description: "Only reviews whose report is not online: pending, failed or expired." },
	},
}

const literatureReviewRecordInputSchema = {
	type: "object" as const,
	properties: {
		review_name: { type: "string", description: "The review's name, as literature_reviews lists it." },
		base_dir: { type: "string", description: "The folder that holds the review's literature_review/ (its base_dir in literature_reviews; default: the workspace root)." },
		status: {
			type: "string",
			enum: ["online", "failed"],
			description: "online: the report was published as an artifact (give artifact_id, artifact_url and version). failed: it was not (give error).",
		},
		artifact_id: { type: "string", description: "The artifact's ID, so the next publish updates it." },
		artifact_url: { type: "string", description: "The artifact's URL." },
		version: { type: "integer", description: "The artifact revision just published." },
		expires_at: { type: "string", description: "When the artifact expires (ISO 8601), if it does." },
		error: { type: "string", description: "Why the publish failed." },
	},
	required: ["review_name", "status"],
}

const literaturePaneInputSchema = {
	type: "object" as const,
	properties: {
		folder: { type: "string", description: "Folder whose reviews, at any depth, the pane lists (default: the workspace root)." },
		output_path: {
			type: "string",
			description: "Where to write the HTML page (default: literature_review/literature_pane.html in the folder).",
		},
		theme: {
			type: "string",
			enum: ["theme-0", "theme-1", "theme-2", "theme-3", "theme-4", "theme-5", "theme-6"],
			description: "The reader's Amp color palette, their color_theme setting (default theme-0). The page follows their light or dark mode by itself.",
		},
	},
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
			"Write the literature report for screened papers to literature_review/<review_name>/outputs/, with a review.json beside it: narrative summary (literature_report.md), per-paper summary table (Markdown and paper_summary_table.csv), analysis_object.json and, in preclinical mode, experiment_extraction.csv. Writes local files only; never reaches the network.",
		inputSchema: citeReportInputSchema,
		async execute(input, ctx) {
			return jsonResult(await writeCiteReport(parseCiteReportInput(input), workspaceRoot(amp), ctx?.signal))
		},
	})

	amp.registerTool({
		name: "literature_reviews",
		description:
			"List the literature reviews saved at or below a folder (every literature_review/<name>/review.json, at any depth), newest first, with each one's folder, base_dir, status (pending, online, failed or expired) and artifact. Reads local files only.",
		inputSchema: literatureReviewsInputSchema,
		async execute(input) {
			return jsonResult(await listLiteratureReviews(input, workspaceRoot(amp)))
		},
	})

	amp.registerTool({
		name: "literature_review_record",
		description:
			"Record in a review's review.json whether publishing its report as an Amp artifact worked: online with the artifact's ID, URL and revision, or failed with the error. Writes local files only.",
		inputSchema: literatureReviewRecordInputSchema,
		async execute(input) {
			return jsonResult(await recordLiteratureReview(input, workspaceRoot(amp)))
		},
	})

	amp.registerTool({
		name: "literature_pane",
		description:
			"Write the Literature pane: one self-contained HTML page listing the reviews at or below a folder (at any depth) with their status and report links, and each review's papers as cards. Publish the returned html_path with the artifact tool as a pages artifact. Writes local files only.",
		inputSchema: literaturePaneInputSchema,
		async execute(input) {
			return jsonResult(await writeLiteraturePane(input, workspaceRoot(amp)))
		},
	})

	await amp.registerSkill({ path: "skills/researching-literature" })
	amp.logger.log("amp-cite plugin registered researching-literature and its literature search tools")
}
