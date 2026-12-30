# amp-cite

Amp-oriented port of [`@fbraza/pi-cite`](https://github.com/fbraza/pi-cite), packaged as one self-contained Amp directory plugin:

1. **Eight literature tools** for PubMed, read-only Zotero ownership checks, combined literature search, Europe PMC open-access full-text excerpts, report generation, saved reviews, and the Literature pane.
2. **A bundled literature skill** that teaches the agent how to use those tools for verified citation search, paper screening, optional full-text escalation, and structured synthesis.

This repository contains the Amp port of the original Pi extension code.

## Current contents

```text
amp-cite/
├── index.ts
├── lib/
│   ├── cite-report.ts
│   ├── europe-pmc.ts
│   ├── literature-pane.ts
│   ├── literature-search.ts
│   ├── pubmed.ts
│   ├── shared.ts
│   ├── report/
│   ├── types.ts
│   └── zotero.ts
├── skills/researching-literature/
│   ├── SKILL.md
│   ├── references/
│   │   ├── preclinical-extraction-guide.md
│   │   ├── pubmed_api_reference.md
│   │   ├── pubmed_common_queries.md
│       ├── pubmed_routine.md
│       └── pubmed_search_syntax.md
└── tests/
    ├── amp-cite.test.ts
    ├── cite-report.test.ts
    ├── regressions.test.ts
    └── reviews.test.ts
```

The plugin explicitly registers its bundled skill with `amp.registerSkill`. Amp exposes it under the qualified name `amp-cite:researching-literature`; there is no separate bare project skill. The skill's `builtin-tools` frontmatter gates all eight plugin tools until the skill is loaded.

## Amp plugin tools

The Amp plugin preserves the original tool names because the skill is written around them:

- `literature_search` — PubMed search plus optional read-only Zotero ownership annotation.
- `pubmed_search` — direct PubMed E-utilities search and metadata retrieval.
- `zotero_search` — read-only Zotero library search.
- `europe_pmc_fulltext` — resolves one DOI, PMID, or PMCID and returns bounded structured excerpts when Europe PMC has open-access JATS; otherwise recommends the PubMed abstract fallback.
- `cite_report` — writes the review deliverables for screened papers to `<base_dir>/literature_review/<review_name>/outputs/`: `literature_report.md`, `paper_summary_table.csv`, `analysis_object.json` and, in preclinical mode, `experiment_extraction.csv`, with a `review.json` beside them in pi-cite's format (schema version 1), so pi-cite's Pi Roam Literature pane reads the same folders. The agent's written review, passed as `synthesis_markdown`, becomes the report, and the generated counts and per-paper table follow it as an appendix. The deprecated `output_dir` still writes the files without a `review.json`. Writes local files only and never reaches the network. Relative paths resolve from the workspace root.
- `literature_reviews` — lists the reviews at or below a folder, at any depth, newest first, with their status: `pending`, `online`, `failed` or `expired`. Hidden folders and tool folders such as `node_modules` are skipped.
- `literature_review_record` — records in `review.json` whether the report was published as an Amp artifact.
- `literature_pane` — writes the Literature pane as one self-contained HTML page: the reviews with their status and report links, and each review's papers as cards, 25 at a time, read from `outputs/search_results.json` or else `outputs/analysis_object.json`. The agent publishes it with the `artifact` tool as a `pages` artifact. Amp does not pass its theme into a `pages` artifact, so `theme` takes the reader's Amp color palette (their `color_theme` setting, `theme-0` to `theme-6`) and builds the page in it; the page follows light or dark mode by itself. The page is a snapshot of the folder; rebuild and republish it after a review changes or the reader changes palette.

The standard workflow searches PubMed with full abstracts and uses Zotero only to annotate whether papers are already owned. Broad reviews use 2–4 focused PubMed-ready queries whose results are merged and deduplicated. Full text is opt-in: the skill escalates a small pivotal set to Europe PMC, records OA provenance and fallback reasons, and never writes to Zotero. Default reports retain their existing Paper Summary Table; reports requested with full text append an explicit `Evidence Source` column.

## Reviews and the Literature pane

Each review lives in its own folder, `<base_dir>/literature_review/<review_name>/`, with `review.json` describing it and the deliverables under `outputs/`. The skill uses `results` as `base_dir`. Reviews can sit anywhere in the workspace, including nested project folders such as `projects/lung/results/literature_review/...`; `literature_reviews` and `literature_pane` find them at any depth.

```text
results/literature_review/trained_immunity_in_transplantation/
├── review.json
└── outputs/
    ├── literature_report.md
    ├── paper_summary_table.csv
    ├── analysis_object.json
    └── search_results.json      (optional: every paper searched)
```

After a review, the skill publishes `literature_report.md` as a document artifact, records it with `literature_review_record`, then rebuilds the pane and publishes it as a `pages` artifact titled `Literature reviews`. The pane lists every review with its paper count, folder and report link, and opens each review's papers as cards with Zotero and PMC tags. Inside Amp, its Publish and Rebuild buttons ask the thread to publish a report or rebuild the pane. It has been tested with reviews of 50, 100, 250 and 500 papers in one page.

## Environment variables

The environment variables are inherited from `pi-cite`:

| Variable | Purpose |
|---|---|
| `NCBI_API_KEY` | Optional PubMed / NCBI E-utilities API key for higher rate limits. |
| `ZOTERO_API_KEY` | Enables read-only Zotero lookup and ownership checks. |
| `ZOTERO_USER_ID` | Optional user ID override when Zotero key introspection is insufficient. |
| `ZOTERO_LIBRARY` | `user` by default; set to `group` for group libraries. |
| `ZOTERO_GROUP_ID` | Required only when `ZOTERO_LIBRARY=group`. |

## Use in Amp

The repository root is the complete Amp directory plugin package. To publish it through a User or Workspace Plugins repository, copy the repository contents into that plugin repository as an `amp-cite/` directory. Keeping the directory intact preserves the implementation, bundled skill, and references.

The source repository deliberately does not place the package under `.amp/plugins/`. The `.amp/` directory is ignored so repository-local Amp configuration can remain unversioned.

After installing or publishing the plugin and reloading plugins, inspect the bundled skill with:

```bash
amp skill info amp-cite:researching-literature
```

The plugin tools return JSON strings containing paper records, provider metadata, and event summaries. Unit tests mock PubMed, Europe PMC, and Zotero network calls; live API checks should be done manually with small result and excerpt bounds.

## Develop

```bash
npm test
npm run pack:check
```

## Porting status

- [x] Repository scaffold created.
- [x] Literature skill and references bundled into the directory plugin.
- [x] Python report scripts replaced by the TypeScript `cite_report` tool.
- [x] Skill registered as `amp-cite:researching-literature` with gated plugin tools.
- [x] PubMed/Zotero TypeScript logic ported from Pi extension to Amp plugin API.
- [x] Europe PMC open-access full-text retrieval added with bounded JATS excerpts.
- [x] Amp plugin tests added.
- [x] README updated with final install and usage instructions.
- [x] pi-cite's review model (`review.json`, schema version 1) and saved-review tools ported.
- [x] Literature pane rebuilt as an Amp `pages` artifact, in the reader's Amp color palette.
- [x] `synthesis_markdown` ported from pi-cite 4.1.0.

## Upstream provenance

This project is derived from `@fbraza/pi-cite` version `0.4.0`, with the review model, Literature pane data and `synthesis_markdown` ported from version `4.1.0`. pi-cite was built for the Pi coding agent. The upstream package used Pi-specific extension metadata, tool registration, rendering, and packaging. This port keeps the PubMed/Zotero behavior and skill resources while replacing the Pi extension adapter with Amp's project plugin API.
