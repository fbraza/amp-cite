/**
 * The literature report, formerly the skill's export_all.py. This builds every file's contents
 * without touching the filesystem; the cite_report tool writes them. The former pickle is
 * analysis_object.json.
 */
import { toCsv } from "./csv.ts"
import { countExperiments, extractAllExperiments, type ExtractionCounts } from "./experiments.ts"
import { synthesizeLiterature, type Synthesis } from "./synthesis.ts"
import { buildTableRows, rowsToMarkdown } from "./table.ts"
import type { Experiment, ReportMode, ReportPaper } from "./types.ts"

export type ReportParams = {
	papers: readonly ReportPaper[]
	topic?: string
	/** The review itself, written by the agent: it becomes the report, with the generated summary and table as an appendix. */
	synthesis_markdown?: string
	mode?: ReportMode
	experiments?: readonly Experiment[]
	full_text_requested?: boolean
}

export type ReportFiles = {
	"literature_report.md": string
	"analysis_object.json": string
	"paper_summary_table.csv"?: string
	"experiment_extraction.csv"?: string
}

export type ReportResult = {
	files: ReportFiles
	rows: number
	synthesis: Synthesis
	experiments?: Experiment[]
	extraction?: ExtractionCounts
}

export function buildReport(params: ReportParams): ReportResult {
	const topic = params.topic ?? ""
	const mode = params.mode ?? "general"
	const fullTextRequested = params.full_text_requested ?? false

	// Preclinical reports need experiment records; extract them from abstracts unless supplied.
	const extracted = mode === "preclinical" && params.experiments === undefined
	const extraction = extracted ? extractAllExperiments(params.papers) : undefined
	const experiments = params.experiments ? [...params.experiments] : extraction?.experiments

	// Build rows first: a missing evidence_source fails before any file content is produced.
	// Extracted records line up with the papers; curated ones are matched by PMID, then DOI.
	const rows = buildTableRows(params.papers, experiments, mode, fullTextRequested, extracted)
	const synthesis = synthesizeLiterature(params.papers, experiments, topic, mode)
	const written = params.synthesis_markdown?.trim() || undefined

	const files: ReportFiles = {
		"literature_report.md": written
			? `${written}\n\n---\n\n## Appendix: screened papers\n\n${synthesis.narrative_markdown}\n\n${rowsToMarkdown(rows)}`
			: `# Literature Report\n\n${synthesis.narrative_markdown}\n\n${rowsToMarkdown(rows)}`,
		"analysis_object.json": JSON.stringify(
			{
				topic,
				mode,
				papers: params.papers,
				experiments: experiments ?? [],
				synthesis,
				synthesis_markdown: written,
				table_rows: rows,
			},
			null,
			2,
		),
	}
	// Like write_csv, no table file is produced for an empty paper set.
	if (rows.length) files["paper_summary_table.csv"] = toCsv(rows)
	// Preclinical deliverables are the same whether the experiments were extracted or curated.
	const preclinical = mode === "preclinical" ? (experiments ?? []) : undefined
	if (preclinical) files["experiment_extraction.csv"] = toCsv(preclinical)

	return {
		files,
		rows: rows.length,
		synthesis,
		...(preclinical ? { experiments: preclinical, extraction: extraction?.counts ?? countExperiments(preclinical) } : {}),
	}
}
