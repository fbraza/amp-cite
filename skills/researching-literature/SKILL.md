---
name: researching-literature
description: Unified literature search, verification, and synthesis workflow for scientific questions. Use when any biological claim needs a verified citation, when reviewing a gene/pathway/disease/drug/target, when surveying preclinical evidence for a target in a disease, when checking novelty, or when turning a paper set into a structured hypothesis synthesis.
builtin-tools:
  - literature_search
  - pubmed_search
  - zotero_search
  - europe_pmc_fulltext
  - cite_report
  - literature_reviews
  - literature_review_record
  - literature_pane
---

# Researching Literature

Unified literature skill replacing the previous split review and preclinical workflows.

## What this skill covers

Use this skill when you need to:
- verify any biological claim with a real citation
- review literature on a gene, pathway, disease, drug, or molecular target
- survey preclinical evidence for a target in a disease context
- check whether a finding appears novel or already published
- synthesize a paper set into hypotheses, contradictions, and evidence-weighted conclusions

Do not use this skill for:
- running computational omics analyses
- generating figures without a literature component
- inventing or guessing citations

## Hard rules

- Every citation must be real and verifiable.
- Never fabricate PMIDs, DOIs, titles, journals, years, or author lists.
- Distinguish human, animal, and in vitro evidence.
- Weight evidence quality by study design and replication.
- Use inline numbered citations like `[1]` or `[1, 2]` in narrative synthesis.
- Ground substantive claims in returned full abstracts or Europe PMC excerpts, never search-result snippets or metadata alone.
- Never reuse a review's name for a different question: the same `review_name` replaces that review's report.
- Never write literature-review outputs anywhere but the review's own folder.

## Standard workflow

### Step 1 — Clarify scope

Determine:
- exact claim, topic, target, or disease
- desired time range
- species restrictions
- study type filters
- whether the task is **general review** or **preclinical extraction mode**
- whether full text is explicitly requested

Ask at most one concise clarification round, and only for materially missing scope that would change the search. Do not re-ask facts the user supplied. If clarification is unnecessary or unanswered, proceed without blocking using the stated defaults: all dates, species, and study designs; general review mode; and abstract-level evidence.

### Step 2 — Name the review

Every review is a folder, `results/literature_review/<review_name>/`, with its report files in `outputs/` and a `review.json` that `cite_report` writes beside them: topic, queries, paper count, files, and whether the report is online as an Amp artifact.

Sum up the search as a `review_name`: 3 to 7 lowercase words or numbers joined by underscores, derived from the scope in Step 1. A review on **trained immunity in transplantation** becomes `trained_immunity_in_transplantation`; others are `sirna_lung_transplant_new_treatments` or `multiomics_ml_biomarkers_in_pgd`.

Call `literature_reviews` first. It lists every review at or below the workspace, nested folders included. Reuse a name only to redo that review; give a different question a different name.

Save `search_log.md` in the review folder, and the merged search results as `outputs/search_results.json` (an object with a `papers` array) when you keep them. At the end of the task, report the review folder and the files written.

### Step 3 — Search

Use the custom literature tool as the primary search path:
- **Primary:** `literature_search`

When calling `literature_search`:
- Always construct `pubmed_query` using PubMed-specific syntax from the references below.
- Use MeSH terms (`[mh]` / `[majr]`), title/abstract terms (`[tiab]`), publication types (`[pt]`), substance names (`[nm]`), date filters, and Boolean logic as appropriate.
- Do not pass a generic natural-language query as `pubmed_query` when a PubMed/MeSH query can be constructed.
- Set `fetch_abstracts: true`. Abstracts are the default evidence depth.

For a broad review, decompose the scope into 2–4 focused, PubMed-ready queries. Use synonyms and relevant facets such as mechanism, intervention, outcomes, and study design rather than relying on one oversized query. A narrow claim-verification task may use one focused query. Call `literature_search` separately for each query, then merge and deduplicate results in this order:
1. DOI
2. PMID
3. PMCID
4. normalized title plus publication year

Record every exact query, its returned count, and the final deduplicated count in `search_log.md`. Separate `literature_search` calls may repeat the read-only Zotero library scan; this is expected and does not change the ownership workflow.

These extension tools are the preferred search path for this skill. Do not fall back to generic `read_web_page` / `web_search` first when one of these typed tools fits the task.

When the `ZOTERO_API_KEY` environment variable is set, `literature_search` automatically cross-checks PubMed candidates against the user's Zotero library after the PubMed search and flags papers already owned (`in_zotero: true`, with the matching `zotero_key`). The full library is fetched once (top-level items, capped at ~2000) and matched by DOI, PMID, PMCID, or title-year — so it catches matches even when one source is missing an identifier. No papers are written to the Zotero library. `in_zotero: false` means the scan covered the whole library; when the library exceeds the cap (`providers.zotero.count` below `providers.zotero.total`), unmatched papers keep `in_zotero` absent. A failed scan keeps the PubMed results and reports `providers.zotero.searched: false` with a `reason`; log it. When no key is set, this step is skipped entirely.

The standalone `zotero_search` tool searches the Zotero library directly by keyword (title/creators/year, and indexed full text when `qmode=everything`) and is useful when you want to surface papers you already own on a topic without going through PubMed.

Read these references before constructing queries:
- `references/pubmed_routine.md`
- `references/pubmed_search_syntax.md`
- `references/pubmed_common_queries.md`

#### Optional full-text escalation

Only retrieve full text when the user explicitly requests it. By default, escalate the 5 most pivotal papers, with a hard cap of 10. Call `europe_pmc_fulltext` once per selected paper, passing exactly one `identifier` and preferring PMCID, then DOI, then PMID; use optional `sections` or `max_chars` only to focus or bound that paper's excerpts. This tool retrieves only Europe PMC open-access JATS and is not a search or batch tool.

- On `status: full_text`, use the returned structured section excerpts. If `truncated` is true, describe the evidence as an **OA full-text excerpt**, not as the complete paper having been read.
- On `status: unavailable` or tool error, use the full PubMed abstract as fallback and record the reason. Do not substitute generic web retrieval as the primary path.
- In `search_log.md`, record the identifier used, OA status and license, retrieval URL, returned sections, truncation state, and any fallback reason.
- For every paper in a full-text-requested report, explicitly set `evidence_source` before calling `cite_report`, using values such as `Europe PMC OA full-text excerpt`, `PubMed abstract (fallback)`, or `Metadata only—not used for substantive claims`.

Full-text availability must not raise or lower a paper's evidence-quality ranking; rank the study design and evidence itself.

### Step 4 — Screen and prioritise

- Treat titles and search-result snippets as triage signals only. Use returned full abstracts or requested Europe PMC excerpts as evidence for substantive claims.
- Use the `in_zotero` flag to distinguish papers you already have from those you still need to acquire. The summary table exposes `In Zotero` (Yes, No, or Unknown when the paper was not checked; do not treat Unknown as missing) plus `DOI` and `Access Link` columns for the non-owned papers: the DOI URL always, and the PMC full-text URL when a PMCID is available.
- Prioritise by relevance, recency, and study type.
- Default to detailed synthesis of the top 20 returned abstracts unless the user asks otherwise.
- For preclinical requests, keep studies with experimental target perturbation evidence.

### Step 5 — Synthesis

The review is yours to write: `cite_report` only counts papers and builds the table. Write it for the user's question, from the abstracts or excerpts you read, as one Markdown document. A good review has:

- A title, the **scope** (what was asked and what was left out), and a **bottom line** that answers the question in a few numbered points, each with its citations.
- **Evidence grading**: what you read in full and what only as an abstract, and what causal, associative, descriptive and review mean in your tables.
- A section per sub-question or theme, each opening with a short answer, then a table of the papers it rests on (PMID, first author, year, journal, species or model, read status, the finding and its direction).
- Where the user gave their own data or hypothesis, a separate section that maps the literature onto it and says it is inference, not validation.
- **Gaps**, **residual risks** and a short **search log** (queries, what was not covered, which papers are in Zotero).

Number the citations `[1, 2]` to match the order of the papers you pass, which is the table's `#` column. Say where studies agree, where they contradict each other, and what remains untested.

1. Write the review first.
2. Call `cite_report` with `review_name`, `base_dir: "results"`, the exact `queries` you ran, the `topic`, your review as `synthesis_markdown`, and the screened papers in citation order: pass `papers` inline, or `papers_path` pointing at a saved JSON file such as `search_results.json` (an array, or an object with `.papers`). Search records are accepted as they are. It writes to `outputs/` `literature_report.md` (your review, then an appendix with the generated summary of counts, year range, study-type and evidence-quality breakdowns, top titles, and the per-paper table), `paper_summary_table.csv` and `analysis_object.json`.
3. To change the review later, call `cite_report` again with the new `synthesis_markdown`. Editing `literature_report.md` by hand is lost the next time it is written. A rewrite sets the review's artifact back to pending, so publish it again (Step 6).

In **preclinical extraction mode** (`mode: "preclinical"`), the table adds Experiment Type, Model System, Assay/Endpoint and Finding Direction, and `experiment_extraction.csv` is written. `cite_report` extracts experiments from titles and abstracts unless you pass curated `experiments` (matched to papers by PMID, then DOI). Read `references/preclinical-extraction-guide.md` for how extraction works and its limits.

When full text was not requested, use the defaults and preserve the exact standard table. When full text was requested, pass `full_text_requested: true`: every paper then needs an explicit `evidence_source`, and the tool fails without writing anything, naming the first paper without one. Never infer or invent provenance.

### Step 6 — Publish the report and the Literature pane

1. Publish the finished `outputs/literature_report.md` with the `artifact` tool as a `document`, titled with the review's topic. If the review's `artifact.id` (in `literature_reviews`) is an artifact you can update, update that artifact instead of creating another.
2. Record the outcome with `literature_review_record`: `status: "online"` with `artifact_id`, `artifact_url` (the artifact's `canonical_url`, which always opens its latest revision) and `version` (its revision), or `status: "failed"` with the `error`. Pass the review's `base_dir` from `literature_reviews`. Do not retry in a loop.
3. Read the user's Amp color palette with `manage_amp` (topic `settings`, operation `get`, keys `["color_theme"]`). Amp does not pass its colors into a `pages` artifact, so the page is built in that palette. Call `literature_pane` with that value as `theme` (with no other arguments it lists every review in the workspace) and publish its `html_path` with the `artifact` tool as `pages`, titled `Literature reviews`, from `content_path`. If this thread already has that artifact (`artifact` list), update it with its ID and current revision.

The pane is a snapshot: rebuild and republish it after each review, after each `literature_review_record`, and when the user asks, such as after changing their Amp color palette, reading `color_theme` again each time. Its Rebuild and Publish buttons ask the thread to do that.

## Evidence quality framework

Rank evidence broadly as:
- **High:** replicated clinical evidence, meta-analysis, systematic review, strong human studies
- **Moderate:** strong animal studies, coherent multi-model evidence, robust mechanistic studies
- **Low/Preliminary:** single-study results, purely computational inference, unreplicated in vitro work

### What to mark as preliminary
- single-study findings
- animal-only findings for human claims
- in vitro findings without in vivo follow-up

### What to refuse without qualification
- causal claims from correlational studies
- claims supported only by retracted work
- claims contradicting the weight of evidence

## Output format

### Narrative section

Your review, passed as `synthesis_markdown`, opens `literature_report.md`: concise prose with inline citations, structured as in Step 5.

### Paper Summary Table

`cite_report` generates it with these columns:

```markdown
## Paper Summary Table

| # | PMID/DOI | In Zotero | Authors (year) | Key Message | Key Results | Key Methods | Study Type | Evidence Quality | DOI | Access Link |
|---|---|---|---|---|---|---|---|---|---|---|
```

### Extra columns for preclinical extraction mode

```markdown
| Experiment Type | Model System | Assay/Endpoint | Finding Direction |
```

These columns come before `DOI` and `Access Link`. Only when full text was explicitly requested, one final column is appended:

```markdown
| Evidence Source |
```

It is not appended for the default abstract workflow.

## Troubleshooting

- **Too few results:** check field tags and spelling, add established synonyms, and relax one overly narrow facet while keeping the core concept.
- **Off-topic results:** add a discriminating MeSH or title/abstract concept, split the query by facet, and re-screen the merged set.
- **Thin synthesis:** verify full abstracts were returned; do not fill gaps from snippets. Run one focused query for the missing mechanism, outcome, or study design.
- **OA text unavailable:** use the PubMed abstract fallback and log the unavailable/error reason; do not imply full-text review.
- **Full-text runs are slow:** keep the default top 5, retrieve once per paper, and never exceed 10.

## Hypothesis synthesis

After reviewing the core paper set, optionally produce:
- explicit hypotheses stated by authors
- implicit mechanistic hypotheses inferred from evidence
- contradiction matrix across papers
- highest-confidence next-step hypotheses

## Expected files

Each review lives in `./results/literature_review/<review_name>/`:
- `review.json` and `search_log.md`
- `outputs/literature_report.md`, `outputs/paper_summary_table.csv` and `outputs/analysis_object.json`
- `outputs/experiment_extraction.csv` in preclinical mode
- `outputs/search_results.json` when you keep the merged search results

The Literature pane page is `./results/literature_review/literature_pane.html` when built from `results/`, else `literature_review/literature_pane.html` in the folder it was built from.

## Companion references

- `references/pubmed_api_reference.md`
- `references/pubmed_routine.md`
- `references/pubmed_search_syntax.md`
- `references/pubmed_common_queries.md`
- `references/preclinical-extraction-guide.md`
