import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { buildReport } from "./report/report.ts"
import type { Experiment, ReportMode, ReportPaper } from "./report/types.ts"
import type { ExtractionCounts } from "./report/experiments.ts"
import type { Synthesis } from "./report/synthesis.ts"
import { openReview, saveReport, type ReviewEntry } from "./report/review.ts"
import { booleanParam, enumParam, resolvePath, stringArrayParam, stringParam } from "./shared.ts"

export type CiteReportParams = {
	/** The review's folder name: files go to <base_dir>/literature_review/<review_name>/outputs/ with a review.json beside them. */
	review_name?: string
	base_dir?: string
	queries?: string[]
	/** Deprecated: a folder to write the report files to, with no review.json. */
	output_dir?: string
	papers?: ReportPaper[]
	papers_path?: string
	topic?: string
	synthesis_markdown?: string
	mode?: ReportMode
	experiments?: Experiment[]
	full_text_requested?: boolean
}

export type CiteReportResult = {
	tool: "cite_report"
	output_dir: string
	/** Absolute path of each written file, keyed by file name. */
	files: Record<string, string>
	rows: number
	synthesis: Synthesis
	extraction?: ExtractionCounts
	review?: ReviewEntry
}

const EXPERIMENT_FIELDS = [
	"doi",
	"title",
	"publication_date",
	"experiment_type",
	"cell_lines",
	"assays",
	"in_vitro_findings",
	"animal_models",
	"endpoints",
	"in_vivo_findings",
	"key_findings",
] as const

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const isStringArray = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string")
const isIdentifier = (value: unknown) => typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
const isAuthors = (value: unknown) => typeof value === "string" || isStringArray(value)

/** Why `value` is not a paper record, or undefined when it is one. Unknown fields are kept. */
function paperProblem(value: unknown): string | undefined {
	if (!isObject(value)) return "is not an object"
	const optional: Array<[string, (field: unknown) => boolean, string]> = [
		["pmid", isIdentifier, "a string or number"],
		["pmcid", (field) => typeof field === "string", "a string"],
		["doi", (field) => typeof field === "string", "a string"],
		["title", (field) => typeof field === "string", "a string"],
		["abstract", (field) => typeof field === "string", "a string"],
		["authors", isAuthors, "a string or an array of strings"],
		["year", (field) => typeof field === "string" || Number.isInteger(field), "a string or an integer"],
		["publication_date", (field) => typeof field === "string", "a string"],
		["publication_types", isStringArray, "an array of strings"],
		["in_zotero", (field) => typeof field === "boolean", "a boolean"],
		["is_preprint", (field) => typeof field === "boolean", "a boolean"],
		["evidence_source", (field) => typeof field === "string", "a string"],
	]
	for (const [key, check, expected] of optional) {
		if (value[key] !== undefined && !check(value[key])) return `has ${key} that is not ${expected}`
	}
	return undefined
}

function experimentProblem(value: unknown): string | undefined {
	if (!isObject(value)) return "is not an object"
	if (!isIdentifier(value.pmid)) return "needs pmid as a string or number"
	if (!isAuthors(value.authors)) return "needs authors as a string or an array of strings"
	const missing = EXPERIMENT_FIELDS.find((key) => typeof value[key] !== "string")
	return missing ? `needs ${missing} as a string` : undefined
}

function checkPapers(value: unknown, label: string): ReportPaper[] {
	if (!Array.isArray(value)) throw new Error(`${label} must be an array of paper records`)
	value.forEach((paper, index) => {
		const problem = paperProblem(paper)
		if (problem) throw new Error(`${label}[${index}] ${problem}`)
	})
	return value as ReportPaper[]
}

export function parseCiteReportInput(input: Record<string, unknown>): CiteReportParams {
	if ((input.papers === undefined) === (input.papers_path === undefined)) {
		throw new Error("Give exactly one of papers or papers_path")
	}
	let experiments: Experiment[] | undefined
	if (input.experiments !== undefined) {
		if (!Array.isArray(input.experiments)) throw new Error("experiments must be an array of experiment records")
		input.experiments.forEach((experiment, index) => {
			const problem = experimentProblem(experiment)
			if (problem) throw new Error(`experiments[${index}] ${problem}`)
		})
		experiments = input.experiments as Experiment[]
	}
	const review_name = stringParam(input, "review_name")
	const output_dir = stringParam(input, "output_dir")
	if ((review_name === undefined) === (output_dir === undefined)) {
		throw new Error("Give review_name (or, deprecated, output_dir), not both")
	}
	return {
		review_name,
		base_dir: stringParam(input, "base_dir"),
		queries: stringArrayParam(input, "queries"),
		output_dir,
		papers: input.papers === undefined ? undefined : checkPapers(input.papers, "papers"),
		papers_path: input.papers_path === undefined ? undefined : stringParam(input, "papers_path", true),
		topic: stringParam(input, "topic"),
		synthesis_markdown: stringParam(input, "synthesis_markdown"),
		mode: enumParam(input, "mode", ["general", "preclinical"]),
		experiments,
		full_text_requested: booleanParam(input, "full_text_requested"),
	}
}

async function loadPapers(params: CiteReportParams, baseDir: string): Promise<ReportPaper[]> {
	if (params.papers) return params.papers
	const path = resolvePath(baseDir, params.papers_path!)
	let data: unknown
	try {
		data = JSON.parse(await readFile(path, "utf8"))
	} catch (error) {
		throw new Error(`Could not read papers from ${path}: ${error instanceof Error ? error.message : String(error)}`)
	}
	const papers = Array.isArray(data) ? data : isObject(data) ? data.papers : undefined
	if (!Array.isArray(papers)) throw new Error(`${path} must hold an array of paper records, or an object with a papers array`)
	return checkPapers(papers, path)
}

/** Build every file first, so invalid input (such as a missing evidence_source) writes nothing. */
export async function writeCiteReport(params: CiteReportParams, baseDir: string, signal?: AbortSignal): Promise<CiteReportResult> {
	const papers = await loadPapers(params, baseDir)
	const report = buildReport({
		papers,
		topic: params.topic,
		synthesis_markdown: params.synthesis_markdown,
		mode: params.mode,
		experiments: params.experiments,
		full_text_requested: params.full_text_requested,
	})
	if (signal?.aborted) throw new Error("Request aborted")
	const review = params.review_name === undefined
		? undefined
		: await openReview(resolvePath(baseDir, params.base_dir ?? "."), params.review_name)
	const outputDir = review ? join(review.folder, "outputs") : resolvePath(baseDir, params.output_dir!)
	await mkdir(outputDir, { recursive: true })
	const files: Record<string, string> = {}
	for (const [name, content] of Object.entries(report.files)) {
		if (content === undefined) continue
		const path = join(outputDir, name)
		await writeFile(path, content, { encoding: "utf8", signal })
		files[name] = path
	}
	const saved = review && await saveReport(review, {
		topic: params.topic ?? review.name.replaceAll("_", " "),
		queries: params.queries ?? [],
		paper_count: papers.length,
		files: Object.keys(files).map((name) => `outputs/${name}`),
	})
	return {
		tool: "cite_report",
		output_dir: outputDir,
		files,
		rows: report.rows,
		synthesis: report.synthesis,
		...(report.extraction ? { extraction: report.extraction } : {}),
		...(saved ? { review: saved } : {}),
	}
}
