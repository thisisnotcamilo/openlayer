use serde::Deserialize;

use super::*;

/// Dumped from the web's own functions by
/// `apps/openlayer-tui/scripts/model-parity/dump-goldens.ts`;
/// `check-model-parity.sh` beside it re-dumps them and runs this module.
const GOLDENS: &str = include_str!("../../tests/parity/models/goldens.json");

#[derive(Deserialize)]
struct Goldens {
    catalogs: HashMap<String, Option<HostModelCatalog>>,
    options: Vec<OptionsGolden>,
    queries: Vec<QueryGolden>,
    context: Vec<ContextGolden>,
    usage: Vec<UsageGolden>,
    condensed: Vec<CondensedGolden>,
}

#[derive(Deserialize)]
struct OptionsGolden {
    catalog: String,
    agent: Option<String>,
    provider: Option<String>,
    options: Vec<OptionGolden>,
}

#[derive(Deserialize)]
struct OptionGolden {
    value: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueryGolden {
    catalog: String,
    agent: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    label: String,
    slug: String,
    effort: Option<Vec<String>>,
    default_effort: Option<String>,
    fast_mode: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextGolden {
    provider: Option<String>,
    model: Option<String>,
    runtime_limit: Option<i64>,
    window: i64,
    warning_threshold: i64,
}

#[derive(Deserialize)]
struct UsageGolden {
    provider: Option<String>,
    used: i64,
    limit: i64,
    percentage: i64,
    level: String,
}

#[derive(Deserialize)]
struct CondensedGolden {
    count: i64,
    text: String,
}

fn goldens() -> Goldens {
    serde_json::from_str(GOLDENS).expect("goldens.json parses")
}

fn registries(goldens: &Goldens) -> HashMap<&str, ModelRegistry> {
    goldens
        .catalogs
        .iter()
        .map(|(name, catalog)| (name.as_str(), ModelRegistry::new(catalog.clone())))
        .collect()
}

/// Collects every mismatch, so one run shows all the answers that drifted.
fn assert_all(mismatches: &[String]) {
    assert!(
        mismatches.is_empty(),
        "{} answers differ from the web:\n{}",
        mismatches.len(),
        mismatches.join("\n")
    );
}

#[test]
fn picker_rows_match_the_web_for_every_catalog_agent_and_provider() {
    let goldens = goldens();
    let registries = registries(&goldens);
    let mismatches: Vec<String> = goldens
        .options
        .iter()
        .filter_map(|golden| {
            let expected: Vec<ModelOption> = golden
                .options
                .iter()
                .map(|option| ModelOption {
                    value: option.value.clone(),
                    label: option.label.clone(),
                })
                .collect();
            let actual = registries[golden.catalog.as_str()]
                .options_for(golden.agent.as_deref(), golden.provider.as_deref());
            (actual != expected).then(|| {
                format!(
                    "{} {:?}/{:?}: {:?} != {:?}",
                    golden.catalog, golden.agent, golden.provider, actual, expected
                )
            })
        })
        .collect();
    assert_all(&mismatches);
}

#[test]
fn labels_slugs_and_capabilities_match_the_web() {
    let goldens = goldens();
    let registries = registries(&goldens);
    let mut mismatches = Vec::new();
    for golden in &goldens.queries {
        let registry = &registries[golden.catalog.as_str()];
        let (agent, provider, model) = (
            golden.agent.as_deref(),
            golden.provider.as_deref(),
            golden.model.as_deref(),
        );
        let case = format!("{} {agent:?}/{provider:?} {model:?}", golden.catalog);
        let label = registry.label_of(agent, provider, model);
        if label != golden.label {
            mismatches.push(format!("{case} label: {label:?} != {:?}", golden.label));
        }
        let slug = registry.resolve_model_slug(agent, provider, model);
        if slug != golden.slug {
            mismatches.push(format!("{case} slug: {slug:?} != {:?}", golden.slug));
        }
        let expected = ModelCapabilities {
            effort: golden.effort.clone(),
            default_effort: golden.default_effort.clone(),
            fast_mode_supported: golden.fast_mode,
        };
        let capabilities = registry.capabilities_of(agent, provider, model);
        if capabilities != expected {
            mismatches.push(format!(
                "{case} capabilities: {capabilities:?} != {expected:?}"
            ));
        }
    }
    assert_all(&mismatches);
}

#[test]
fn context_windows_and_warning_thresholds_match_the_web() {
    let mismatches: Vec<String> = goldens()
        .context
        .iter()
        .filter_map(|golden| {
            let (provider, model) = (golden.provider.as_deref(), golden.model.as_deref());
            let actual = (
                effective_context_window(provider, model, golden.runtime_limit),
                warning_threshold(provider, model),
            );
            (actual != (golden.window, golden.warning_threshold)).then(|| {
                format!(
                    "{provider:?} {model:?} {:?}: {actual:?} != {:?}",
                    golden.runtime_limit,
                    (golden.window, golden.warning_threshold)
                )
            })
        })
        .collect();
    assert_all(&mismatches);
}

#[test]
fn usage_percentages_and_levels_match_the_web() {
    let mismatches: Vec<String> = goldens()
        .usage
        .iter()
        .filter_map(|golden| {
            let percentage =
                usage_percentage(golden.provider.as_deref(), golden.used, golden.limit);
            let level = match ContextLevel::of(percentage) {
                ContextLevel::Ok => "ok",
                ContextLevel::Warning => "warning",
                ContextLevel::Critical => "critical",
            };
            ((percentage, level) != (golden.percentage, golden.level.as_str())).then(|| {
                format!(
                    "{:?} {}/{}: {percentage} {level} != {} {}",
                    golden.provider, golden.used, golden.limit, golden.percentage, golden.level
                )
            })
        })
        .collect();
    assert_all(&mismatches);
}

#[test]
fn condensed_token_counts_match_the_web() {
    let mismatches: Vec<String> = goldens()
        .condensed
        .iter()
        .filter_map(|golden| {
            let text = format_condensed_token_count(golden.count);
            (text != golden.text)
                .then(|| format!("{}: {text:?} != {:?}", golden.count, golden.text))
        })
        .collect();
    assert_all(&mismatches);
}
