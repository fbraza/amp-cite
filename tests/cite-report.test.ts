import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import ampCitePlugin from "../index.ts"
import { parseCiteReportInput, writeCiteReport } from "../lib/cite-report.ts"
import { toCsv } from "../lib/report/csv.ts"
import { extractAllExperiments } from "../lib/report/experiments.ts"
import { buildReport } from "../lib/report/report.ts"
import { classifyEvidenceQuality, classifyStudyType } from "../lib/report/synthesis.ts"
import { buildTableRows, truncate } from "../lib/report/table.ts"

const paper = () => ({
	pmid: "12345",
	doi: "10.1000/example",
	title: "Example paper",
	abstract: "Example abstract.",
	authors: ["Smith J"],
	year: "2024",
})

const generalHeaders = [
	"#",
	"PMID/DOI",
	"In Zotero",
	"Authors (year)",
	"Key Message",
	"Key Results",
	"Key Methods",
	"Study Type",
	"Evidence Quality",
	"DOI",
	"Access Link",
]

async function withDirectory(run: (directory: string) => Promise<void>) {
	const directory = await mkdtemp(join(tmpdir(), "amp-cite-report-"))
	try {
		await run(directory)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

async function runTool(params: Record<string, unknown>, cwd: string) {
	return writeCiteReport(parseCiteReportInput(params), cwd)
}

test("literature table default headers remain exactly backward compatible", () => {
	assert.deepEqual(Object.keys(buildTableRows([paper()])[0]!), generalHeaders)
	assert.deepEqual(Object.keys(buildTableRows([paper()], [], "preclinical")[0]!), [
		...generalHeaders.slice(0, -2),
		"Experiment Type",
		"Model System",
		"Assay/Endpoint",
		"Finding Direction",
		"DOI",
		"Access Link",
	])
})

test("full-text opt-in appends explicit evidence provenance, and fails clearly without it", () => {
	const rows = buildTableRows([{ ...paper(), evidence_source: "Europe PMC OA full-text excerpt" }], [], "general", true)
	assert.deepEqual(Object.keys(rows[0]!), [...generalHeaders, "Evidence Source"])
	assert.equal(rows[0]!["Evidence Source"], "Europe PMC OA full-text excerpt")
	assert.throws(
		() => buildTableRows([paper()], [], "general", true),
		/Evidence provenance is required for PMID:12345.*set evidence_source explicitly for every paper/,
	)
})

test("exports carry opt-in provenance through markdown, CSV and analysis JSON", () => {
	const plain = buildReport({ papers: [paper()] })
	assert.deepEqual(Object.keys(plain.files), ["literature_report.md", "analysis_object.json", "paper_summary_table.csv"])
	assert.equal(plain.files["paper_summary_table.csv"]!.split("\r\n")[0], generalHeaders.join(","))
	assert.doesNotMatch(plain.files["literature_report.md"], /Evidence Source/)

	const withSource = buildReport({ papers: [{ ...paper(), evidence_source: "Europe PMC OA full-text excerpt" }], full_text_requested: true })
	const [header, row] = withSource.files["paper_summary_table.csv"]!.split("\r\n")
	assert.equal(header, [...generalHeaders, "Evidence Source"].join(","))
	assert.ok(row!.endsWith(",Europe PMC OA full-text excerpt"))
	assert.equal(JSON.parse(withSource.files["analysis_object.json"]).table_rows[0]["Evidence Source"], "Europe PMC OA full-text excerpt")
})

test("the written review is the report, and the generated summary and table follow it as an appendix", async () => {
	const markdown = (synthesis_markdown?: string) => buildReport({ papers: [paper()], topic: "NLRP3", synthesis_markdown }).files["literature_report.md"]
	assert.match(markdown("# My review\n\nStudies agree that X [1]. \n"), /^# My review\n\nStudies agree that X \[1\]\.\n\n---\n\n## Appendix: screened papers\n\nLiterature summary for \*\*NLRP3\*\*\.[\s\S]*## Paper Summary Table/)
	for (const none of [markdown(), markdown("  \n ")]) assert.match(none, /^# Literature Report\n\nLiterature summary for[\s\S]*## Paper Summary Table/)
	assert.equal(JSON.parse(buildReport({ papers: [paper()], synthesis_markdown: "Text." }).files["analysis_object.json"]).synthesis_markdown, "Text.")
	await withDirectory(async (cwd) => {
		const result = await runTool({ papers: [paper()], output_dir: "review", synthesis_markdown: "# Written review" }, cwd)
		assert.match(await readFile(result.files["literature_report.md"]!, "utf8"), /^# Written review\n\n---\n\n## Appendix/)
	})
})

test("an empty paper set produces a report and analysis but no table CSV", () => {
	const result = buildReport({ papers: [] })
	assert.equal(result.rows, 0)
	assert.equal(result.files["paper_summary_table.csv"], undefined)
	assert.match(result.files["literature_report.md"], /_No papers available\._/)
})

test("preclinical reports extract experiments unless they are supplied", () => {
	const abstract =
		"MCF-7 cells were transfected and viability (MTT) assays showed that knockdown significantly reduced growth in vitro. " +
		"In nude mice, xenograft tumor volume was significantly reduced after treatment in vivo."
	const extracted = buildReport({ papers: [{ ...paper(), abstract }], mode: "preclinical" })
	assert.equal(extracted.experiments?.[0]?.experiment_type, "both")
	assert.equal(extracted.experiments?.[0]?.cell_lines, "MCF-7")
	assert.deepEqual(extracted.synthesis.experiment_type_breakdown, { both: 1 })
	assert.match(extracted.files["paper_summary_table.csv"]!, /,both,MCF-7,/)

	const supplied = buildReport({ papers: [paper()], mode: "preclinical", experiments: [] })
	assert.deepEqual(supplied.experiments, [])
	assert.equal(supplied.files["experiment_extraction.csv"], "")
	assert.equal(buildReport({ papers: [paper()] }).experiments, undefined)
})

test("study type and evidence quality follow the original precedence", () => {
	assert.equal(classifyStudyType({ publication_types: ["Meta-Analysis"] }), "Systematic review / meta-analysis")
	assert.equal(classifyStudyType({ publication_types: ["Clinical Trial, Phase II"] }), "Clinical study")
	assert.equal(classifyStudyType({ is_preprint: true, abstract: "in vivo" }), "Preprint")
	assert.equal(classifyStudyType({ abstract: "mice and a cell line" }), "In vitro + in vivo")
	assert.equal(classifyEvidenceQuality({ is_preprint: true }), "Preliminary (preprint)")
	assert.equal(classifyEvidenceQuality({ abstract: "xenograft" }), "Moderate")
})

test("CSV quoting and truncation match Python's csv module and slicing", () => {
	assert.equal(toCsv([{ a: 'say "hi", ok', b: "line\nbreak", c: 3 }]), 'a,b,c\r\n"say ""hi"", ok","line\nbreak",3\r\n')
	assert.equal(toCsv([{ only: "" }]), 'only\r\n""\r\n')
	const emoji = "✨".repeat(200)
	assert.equal(Array.from(truncate(emoji)).length, 160)
	assert.ok(truncate(emoji).endsWith("…"))
	const { experiments } = extractAllExperiments([{ ...paper(), abstract: "In vitro macrophages showed increased cytokine production." }])
	// List-valued authors are joined, not written as a Python list literal.
	assert.match(toCsv(experiments).split("\r\n")[1]!, /^12345,10\.1000\/example,Example paper,Smith J,,in_vitro,/)
})

test("cite_report writes every report file into output_dir and returns their paths", async () => {
	await withDirectory(async (cwd) => {
		const data = await runTool({ papers: [paper()], topic: "NLRP3", output_dir: "review", mode: "preclinical" }, cwd)
		const outputDir = join(cwd, "review")
		assert.equal(data.output_dir, outputDir)
		assert.deepEqual(Object.keys(data.files).sort(), [
			"analysis_object.json",
			"experiment_extraction.csv",
			"literature_report.md",
			"paper_summary_table.csv",
		])
		for (const path of Object.values(data.files)) assert.ok(path.startsWith(outputDir) && existsSync(path), path)
		assert.match(await readFile(data.files["literature_report.md"]!, "utf8"), /Literature summary for \*\*NLRP3\*\*\./)
		assert.equal(JSON.parse(await readFile(data.files["analysis_object.json"]!, "utf8")).mode, "preclinical")
		assert.equal(data.rows, 1)
		assert.deepEqual(data.synthesis.year_range, [2024, 2024])
		assert.deepEqual(data.extraction, { processed: 1, in_vitro: 0, in_vivo: 0, both: 0, unclassified: 1 })
	})
})

test("cite_report reads saved search results and rejects bad input before writing", async () => {
	await withDirectory(async (cwd) => {
		const record = { ...paper(), year: 2024, source: "pubmed", sources: ["pubmed"], mesh_terms: [], in_zotero: true, zotero_key: "Z1" }
		await writeFile(join(cwd, "search_results.json"), JSON.stringify({ searches: [], papers: [record] }))
		await writeFile(join(cwd, "papers.json"), JSON.stringify([record]))
		for (const papers_path of ["search_results.json", "@papers.json"]) {
			const result = await runTool({ papers_path, output_dir: `out-${papers_path.length}` }, cwd)
			assert.match(await readFile(result.files["paper_summary_table.csv"]!, "utf8"), /,Yes,/)
		}
		await writeFile(join(cwd, "bad.json"), JSON.stringify({ results: [] }))
		await assert.rejects(runTool({ papers_path: "bad.json", output_dir: "bad" }, cwd), /must hold an array of paper records/)
		await assert.rejects(runTool({ papers_path: "missing.json", output_dir: "bad" }, cwd), /Could not read papers from/)
		await assert.rejects(runTool({ output_dir: "bad" }, cwd), /exactly one of papers or papers_path/)
		await assert.rejects(runTool({ papers: [paper()], papers_path: "papers.json", output_dir: "bad" }, cwd), /exactly one of papers or papers_path/)
		await assert.rejects(runTool({ papers: [{ title: 3 }], output_dir: "bad" }, cwd), /papers\[0\] has title that is not a string/)
		await assert.rejects(runTool({ papers: [paper()], experiments: [{ pmid: "1" }], output_dir: "bad" }, cwd), /experiments\[0\] needs authors/)
		await assert.rejects(
			runTool({ papers: [paper()], output_dir: "bad", full_text_requested: true }, cwd),
			/Evidence provenance is required for PMID:12345/,
		)
		assert.equal(existsSync(join(cwd, "bad")), false)
	})
})

test("the registered cite_report tool resolves relative paths from the workspace root", async () => {
	await withDirectory(async (cwd) => {
		const tools: Array<{ name: string; execute: (input: Record<string, unknown>, ctx: unknown) => Promise<string> }> = []
		await ampCitePlugin({
			registerTool(tool: any) {
				tools.push(tool)
			},
			async registerSkill() {
				return { unsubscribe() {} }
			},
			logger: { log() {} },
			system: { workspaceRoot: pathToFileURL(cwd) },
			helpers: { filePathFromURI: (uri: URL) => uri.pathname },
		} as any)
		const tool = tools.find((candidate) => candidate.name === "cite_report")!
		const parsed = JSON.parse(await tool.execute({ papers: [paper()], output_dir: "review" }, { signal: new AbortController().signal }))
		assert.equal(parsed.tool, "cite_report")
		assert.equal(parsed.output_dir, join(cwd, "review"))
		assert.ok(existsSync(join(cwd, "review", "literature_report.md")))
	})
})
