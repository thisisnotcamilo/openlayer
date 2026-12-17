use serde::Deserialize;

use super::*;

const GOLDENS: &str = include_str!("../../tests/parity/slash-commands/goldens.json");

#[derive(Deserialize)]
struct Goldens {
    merges: Vec<MergeGolden>,
    matches: Vec<MatchGolden>,
    rewrites: Vec<RewriteGolden>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MergeGolden {
    case: String,
    rows: Vec<GoldenRow>,
    workspace_path: String,
    omit: bool,
    expected: Vec<SlashCommand>,
}

#[derive(Deserialize)]
struct GoldenRow {
    workspace_path: String,
    commands: Vec<Reported>,
    skills: Vec<Reported>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatchGolden {
    query: String,
    at_start_of_message: bool,
    expected: Vec<String>,
}

#[derive(Deserialize)]
struct RewriteGolden {
    input: String,
    expected: String,
}

fn goldens() -> Goldens {
    serde_json::from_str(GOLDENS).unwrap()
}

fn rows(golden: &[GoldenRow]) -> Vec<ReportedCommands> {
    golden
        .iter()
        .map(|row| ReportedCommands {
            key: row.workspace_path.clone(),
            host_id: "host".into(),
            agent: "claude".into(),
            workspace_path: row.workspace_path.clone(),
            commands: row.commands.clone(),
            skills: row.skills.clone(),
        })
        .collect()
}

#[test]
fn merges_match_the_web() {
    for golden in goldens().merges {
        // Given a host's reports for the case, when merged with the composer's fallback
        let merged = available(
            &rows(&golden.rows),
            "host",
            "claude",
            &golden.workspace_path,
            composer_fallback(),
            golden.omit,
        );
        // Then the list is the web's, in its order
        assert_eq!(merged, golden.expected, "{}", golden.case);
    }
}

#[test]
fn reports_for_another_host_or_agent_are_ignored() {
    // Given the golden's richest case reported by another host
    let golden = goldens().merges.into_iter().nth(1).unwrap();
    let mut other = rows(&golden.rows);
    for row in &mut other {
        row.host_id = "other".into();
    }
    // Then the fallback list shows, as for a host with no report
    let merged = available(
        &other,
        "host",
        "claude",
        "/work/app",
        composer_fallback(),
        false,
    );
    assert_eq!(merged, composer_fallback());
}

#[test]
fn matches_match_the_web() {
    let goldens = goldens();
    // Given the list the web matched against
    let golden = &goldens.merges[1];
    let commands = available(
        &rows(&golden.rows),
        "host",
        "claude",
        &golden.workspace_path,
        composer_fallback(),
        false,
    );
    for golden in goldens.matches {
        // When a query is typed at or away from the start of the message
        let names: Vec<String> = matching(&commands, &golden.query, golden.at_start_of_message)
            .into_iter()
            .map(|c| c.name)
            .collect();
        // Then the same commands come back in the same order
        assert_eq!(
            names, golden.expected,
            "{:?} at start {}",
            golden.query, golden.at_start_of_message
        );
    }
}

#[test]
fn message_text_matches_the_web() {
    for golden in goldens().rewrites {
        // Given a draft holding picked commands, then the text sent is the web's
        assert_eq!(
            message_text(&golden.input),
            golden.expected,
            "{:?}",
            golden.input
        );
    }
}

#[test]
fn the_list_opens_on_a_slash_word_being_typed() {
    // Given drafts ending in a slash word, at the start or after a space, then the list opens
    assert_eq!(typed_query("/"), Some(("", true)));
    assert_eq!(typed_query("/rpi"), Some(("rpi", true)));
    assert_eq!(typed_query("  /comp"), Some(("comp", true)));
    assert_eq!(typed_query("please /rpi:cr"), Some(("rpi:cr", false)));
    assert_eq!(typed_query("line one\n/hl"), Some(("hl", false)));
    // And it stays closed inside a word, after a finished word, or on a path's later segment
    assert_eq!(typed_query("a/b"), None);
    assert_eq!(typed_query("/rpi:create-plan "), None);
    assert_eq!(typed_query("plain"), None);
}

#[test]
fn an_alias_inserts_its_target() {
    // Given the fallback's aliases, then picking one inserts the command it stands for
    let alias = composer_fallback()
        .iter()
        .find(|c| c.insert_text.is_some())
        .unwrap();
    assert_eq!(alias.inserted(), alias.insert_text.as_deref().unwrap());
    assert_ne!(alias.inserted(), alias.name);
}
