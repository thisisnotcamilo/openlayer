use std::sync::Arc;

use openlayer_client::view::markdown::{self, Body, Inline};
use openlayer_client::view::{ItemKey, ToolCall, ToolOutcome, TranscriptItem, Turn};

use crate::matches::{From, folded, step};

#[derive(Debug)]
pub struct TranscriptSearch {
    query: String,
    at: Option<(ItemKey, usize)>,
    /// How often each item of a turn matches. A turn that did not change keeps its `Arc`, so
    /// live text costs the open turn's search, not the session's.
    turns: Vec<(Arc<Turn>, Vec<usize>)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Nothing {
    Found,
    Folded,
}

impl TranscriptSearch {
    pub(crate) fn new(query: String) -> Self {
        Self {
            query,
            at: None,
            turns: Vec::new(),
        }
    }

    pub fn query(&self) -> &str {
        &self.query
    }

    pub fn at(&self) -> Option<(&ItemKey, usize)> {
        self.at.as_ref().map(|(key, nth)| (key, *nth))
    }

    pub(crate) fn step(
        &mut self,
        turns: &[Arc<Turn>],
        cursor: Option<&ItemKey>,
        forward: bool,
        count: Option<u32>,
    ) -> Result<(ItemKey, bool), Nothing> {
        self.refresh(turns);
        let counted = |compacted: bool| {
            self.turns
                .iter()
                .filter(move |(turn, _)| turn.compacted == compacted)
                .flat_map(|(turn, counts)| turn.keys.iter().zip(counts))
        };
        let found: Vec<(&ItemKey, usize)> = counted(false)
            .flat_map(|(key, &count)| (0..count).map(move |nth| (key, nth)))
            .collect();
        let here = self
            .at
            .as_ref()
            .filter(|(key, _)| cursor == Some(key))
            .and_then(|(key, nth)| found.iter().position(|at| *at == (key, *nth)));
        let from = here.map_or_else(
            || match cursor {
                Some(cursor) => From::Between {
                    before: found.partition_point(|(key, _)| *key < cursor),
                    after: found.partition_point(|(key, _)| *key <= cursor),
                },
                None => From::Between {
                    before: found.len(),
                    after: found.len(),
                },
            },
            From::Match,
        );
        let Some((index, wrapped)) = step(found.len(), from, forward, count.unwrap_or(1)) else {
            let folded = counted(true).any(|(_, &count)| count > 0);
            return Err(if folded {
                Nothing::Folded
            } else {
                Nothing::Found
            });
        };
        let (key, nth) = found[index];
        let key = key.clone();
        self.at = Some((key.clone(), nth));
        Ok((key, wrapped))
    }

    fn refresh(&mut self, turns: &[Arc<Turn>]) {
        let query = folded(&self.query);
        let mut known = std::mem::take(&mut self.turns).into_iter().peekable();
        self.turns = turns
            .iter()
            .map(|turn| {
                // Turns keep their order, so the known ones are met in passing.
                while known
                    .next_if(|(old, _)| {
                        !Arc::ptr_eq(old, turn) && old.keys.first() < turn.keys.first()
                    })
                    .is_some()
                {}
                known
                    .next_if(|(old, _)| Arc::ptr_eq(old, turn))
                    .unwrap_or_else(|| {
                        let count = |item| {
                            let found = |text: &String| line(text).matches(&query).count();
                            searched(item).iter().map(found).sum()
                        };
                        (Arc::clone(turn), turn.items.iter().map(count).collect())
                    })
            })
            .collect();
    }
}

fn line(text: &str) -> String {
    folded(text).replace('\n', " ")
}

fn searched(item: &TranscriptItem) -> Vec<String> {
    match item {
        TranscriptItem::User { text, .. }
        | TranscriptItem::Assistant { text, .. }
        | TranscriptItem::Thinking { text, .. } => {
            let plain = |inlines: &Vec<Inline>| inlines.iter().map(|i| i.text.as_str()).collect();
            let mut texts: Vec<String> = Vec::new();
            for block in markdown::parse(text) {
                match block.body {
                    Body::Text { inlines, .. } => texts.push(plain(&inlines)),
                    Body::Code(code) => texts.push(code),
                    Body::Rule => {}
                    Body::Table(table) => {
                        texts.extend(
                            table
                                .head
                                .iter()
                                .chain(table.rows.iter().flatten())
                                .map(plain),
                        );
                    }
                }
            }
            texts
        }
        TranscriptItem::Tool(call) => {
            let mut texts = vec![call.name.clone(), format!("{:#}", call.input)];
            if let ToolOutcome::Done {
                result: Some(result),
            } = &call.outcome
            {
                texts.push(result.clone());
            }
            let child = |child: &ToolCall| format!("{} {}", child.name, input_summary(child));
            texts.extend(call.children.iter().map(child));
            texts
        }
        TranscriptItem::System { text, .. } => vec![text.clone()],
    }
}

/// The part of a tool's input a person reads first. Unlike `Approval::input_summary`, it may be
/// the agent's own description, which must not stand in for what an approval would run.
pub fn input_summary(call: &ToolCall) -> String {
    [
        "command",
        "file_path",
        "path",
        "url",
        "pattern",
        "query",
        "description",
    ]
    .iter()
    .find_map(|key| call.input.get(*key)?.as_str())
    .map_or_else(
        || call.input.to_string(),
        |summary| summary.lines().next().unwrap_or("").to_owned(),
    )
}
