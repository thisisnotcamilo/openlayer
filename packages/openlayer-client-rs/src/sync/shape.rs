//! The Electric 1.x shape log protocol for one shape: request position and materialized rows.
//!
//! Ported from the S1 spike. Protocol sources: `@electric-sql/client` 1.5.28 and, for tags and
//! move events, `@tanstack/electric-db-collection` 0.4.10 (`src/tag-index.ts`, `src/electric.ts`).
//! Only the full log is followed: per-task routes need no subsets (ADR-03).

use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value};

use super::rows::Schema;

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
struct TrackedRow {
    value: Map<String, Value>,
    /// `/`-separated tags; an empty segment does not take part in that disjunct.
    tags: Vec<String>,
    /// One flag per DNF position, for shapes whose `where` has subqueries.
    active_conditions: Option<Vec<bool>>,
}

/// The transactions an initial snapshot already contains (`snapshot-end`), as Postgres
/// visibility: committed before `xmin`, or before `xmax` and not in progress.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SnapshotBounds {
    pub xmin: u64,
    pub xmax: u64,
    pub xip: HashSet<u64>,
}

impl SnapshotBounds {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub fn contains(&self, txid: u64) -> bool {
        txid < self.xmin || (txid < self.xmax && !self.xip.contains(&txid))
    }
}

/// What one response body changed.
#[derive(Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct Batch {
    /// Keys inserted or updated and still present.
    pub changed: BTreeSet<String>,
    pub removed: BTreeSet<String>,
    pub txids: Vec<u64>,
    pub snapshots: Vec<SnapshotBounds>,
    pub up_to_date: bool,
    /// The shape was reset; every row is gone until the next `up-to-date`.
    pub must_refetch: bool,
}

impl Batch {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn change(&mut self, key: String) {
        self.removed.remove(&key);
        self.changed.insert(key);
    }

    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn remove(&mut self, key: String) {
        self.changed.remove(&key);
        self.removed.insert(key);
    }
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
pub(crate) struct Shape {
    pub handle: Option<String>,
    pub offset: String,
    pub cursor: Option<String>,
    pub up_to_date: bool,
    pub schema: Schema,
    rows: HashMap<String, TrackedRow>,
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn as_u64(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )
)]
fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|t| t.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

impl Shape {
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub fn new() -> Self {
        Self {
            handle: None,
            offset: "-1".to_owned(),
            cursor: None,
            up_to_date: false,
            schema: Schema::new(),
            rows: HashMap::new(),
        }
    }

    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub fn row(&self, key: &str) -> Option<&Map<String, Value>> {
        self.rows.get(key).map(|row| &row.value)
    }

    /// Starts over from `offset=-1`, as a `409` or a `must-refetch` control requires.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    pub fn reset(&mut self, next_handle: Option<String>) {
        *self = Self {
            handle: next_handle,
            ..Self::new()
        };
    }

    /// Applies a response body. A `must-refetch` resets the shape and drops the rest of the body.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    #[allow(
        clippy::too_many_lines,
        reason = "one pass over Electric's message kinds in protocol order, carried as is"
    )]
    pub fn apply_messages(&mut self, messages: Vec<Value>, next_handle: Option<String>) -> Batch {
        let mut batch = Batch::default();
        for message in messages {
            let Value::Object(mut message) = message else {
                continue;
            };
            let headers = message.remove("headers").unwrap_or(Value::Null);
            match headers["control"].as_str() {
                Some("up-to-date") => {
                    self.up_to_date = true;
                    batch.up_to_date = true;
                    continue;
                }
                Some("must-refetch") => {
                    self.reset(next_handle);
                    return Batch {
                        must_refetch: true,
                        ..Batch::default()
                    };
                }
                Some("snapshot-end") => {
                    batch.snapshots.push(SnapshotBounds {
                        xmin: as_u64(&headers["xmin"]).unwrap_or(0),
                        xmax: as_u64(&headers["xmax"]).unwrap_or(0),
                        xip: headers["xip_list"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(as_u64)
                            .collect(),
                    });
                    continue;
                }
                Some(_) => continue,
                None => {}
            }
            if let Some(event) = headers["event"].as_str() {
                let patterns: Vec<(usize, String)> = headers["patterns"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|p| {
                        Some((
                            usize::try_from(p["pos"].as_u64()?).ok()?,
                            p["value"].as_str()?.to_owned(),
                        ))
                    })
                    .collect();
                for key in self.apply_move(event == "move-out", &patterns) {
                    batch.remove(key);
                }
                continue;
            }
            let Some(key) = message
                .remove("key")
                .and_then(|key| key.as_str().map(str::to_owned))
            else {
                continue;
            };
            batch.txids.extend(
                headers["txids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(as_u64),
            );
            let active = headers["active_conditions"].as_array().map(|flags| {
                flags
                    .iter()
                    .map(|flag| flag.as_bool().unwrap_or(false))
                    .collect()
            });
            let value = match message.remove("value") {
                Some(Value::Object(value)) => value,
                _ => Map::new(),
            };
            match headers["operation"].as_str() {
                Some("insert") => {
                    let tags = strings(&headers["tags"]);
                    self.rows.insert(
                        key.clone(),
                        TrackedRow {
                            value,
                            tags,
                            active_conditions: active,
                        },
                    );
                    batch.change(key);
                }
                Some("update") => {
                    // An update carries only the changed columns plus the primary key.
                    let Some(row) = self.rows.get_mut(&key) else {
                        continue;
                    };
                    row.value.extend(value);
                    let removed = strings(&headers["removed_tags"]);
                    row.tags.retain(|tag| !removed.contains(tag));
                    for tag in strings(&headers["tags"]) {
                        if !row.tags.contains(&tag) {
                            row.tags.push(tag);
                        }
                    }
                    if active.is_some() {
                        row.active_conditions = active;
                    }
                    batch.change(key);
                }
                Some("delete") if self.rows.remove(&key).is_some() => batch.remove(key),
                _ => {}
            }
        }
        batch
    }

    /// Move-in and move-out for shapes whose `where` has subqueries; returns the keys that left.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "scaffold: reached once a todo!() body that uses it is filled in"
        )
    )]
    fn apply_move(&mut self, out: bool, patterns: &[(usize, String)]) -> Vec<String> {
        // shortcut: a linear scan over rows instead of TanStack's tag index; fine for per-task shapes,
        // upgrade for shapes with tens of thousands of rows.
        let matches = |tag: &str, pos: usize, value: &str| tag.split('/').nth(pos) == Some(value);
        let mut left = Vec::new();
        self.rows.retain(|key, row| {
            let mut touched = false;
            for (pos, value) in patterns {
                if !row.tags.iter().any(|tag| matches(tag, *pos, value)) {
                    continue;
                }
                touched = true;
                match &mut row.active_conditions {
                    Some(active) => {
                        if let Some(slot) = active.get_mut(*pos) {
                            *slot = !out;
                        }
                    }
                    None if out => row.tags.retain(|tag| !matches(tag, *pos, value)),
                    None => {}
                }
            }
            let visible = !touched
                || match &row.active_conditions {
                    // A row stays while one disjunct has all its participating positions active.
                    Some(active) => row.tags.iter().any(|tag| {
                        tag.split('/')
                            .enumerate()
                            .filter(|(_, segment)| !segment.is_empty())
                            .all(|(position, _)| active.get(position) == Some(&true))
                    }),
                    None => !row.tags.is_empty(),
                };
            if !visible {
                left.push(key.clone());
            }
            visible
        });
        left
    }
}

#[cfg(test)]
#[allow(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use serde_json::json;

    use super::*;

    fn apply(shape: &mut Shape, messages: Value) -> Batch {
        let Value::Array(messages) = messages else {
            unreachable!()
        };
        shape.apply_messages(messages, Some("next-handle".into()))
    }

    #[test]
    fn a_partial_update_merges_into_the_row_and_keeps_untouched_columns() {
        // Given a full insert, when an update carries only `content_text` and the key, then other columns remain
        let mut shape = Shape::new();
        apply(
            &mut shape,
            json!([{"key": "k", "value": {"id": "1", "content_text": "a", "kind": "comment"}, "headers": {"operation": "insert"}}]),
        );
        let batch = apply(
            &mut shape,
            json!([
                {"key": "k", "value": {"id": "1", "content_text": "b"}, "headers": {"operation": "update", "txids": [42]}},
                {"headers": {"control": "up-to-date"}}
            ]),
        );
        assert_eq!(batch.txids, vec![42]);
        assert!(batch.up_to_date && batch.changed.contains("k"));
        let row = shape.row("k").unwrap();
        assert_eq!(
            (row["content_text"].as_str(), row["kind"].as_str()),
            (Some("b"), Some("comment"))
        );
    }

    #[test]
    fn an_update_for_an_unknown_row_is_ignored_and_a_delete_reports_the_key() {
        let mut shape = Shape::new();
        let batch = apply(
            &mut shape,
            json!([{"key": "ghost", "value": {"id": "g"}, "headers": {"operation": "update"}}]),
        );
        assert!(shape.row("ghost").is_none() && batch.changed.is_empty());
        apply(
            &mut shape,
            json!([{"key": "k", "value": {"id": "1"}, "headers": {"operation": "insert"}}]),
        );
        let batch = apply(
            &mut shape,
            json!([{"key": "k", "headers": {"operation": "delete"}}]),
        );
        assert_eq!(batch.removed, BTreeSet::from(["k".to_owned()]));
        assert!(shape.row("k").is_none());
    }

    #[test]
    fn must_refetch_in_a_body_drops_every_row_and_the_rest_of_the_body() {
        // Given a synced shape, when a body carries must-refetch before more changes, then the shape restarts
        let mut shape = Shape::new();
        apply(
            &mut shape,
            json!([{"key": "k", "value": {"id": "1"}, "headers": {"operation": "insert"}}, {"headers": {"control": "up-to-date"}}]),
        );
        shape.offset = "5_0".into();
        let batch = apply(
            &mut shape,
            json!([{"headers": {"control": "must-refetch"}}, {"key": "j", "value": {"id": "2"}, "headers": {"operation": "insert"}}]),
        );
        assert!(batch.must_refetch && batch.changed.is_empty());
        assert!(shape.row("k").is_none() && shape.row("j").is_none());
        assert_eq!(
            (
                shape.offset.as_str(),
                shape.handle.as_deref(),
                shape.up_to_date
            ),
            ("-1", Some("next-handle"), false)
        );
    }

    #[test]
    fn move_out_removes_a_row_whose_only_disjunct_lost_its_condition() {
        // Given row a visible only through position 1 and row b also visible through position 0,
        // when position 1 moves out, then a leaves and b stays
        let mut shape = Shape::new();
        apply(
            &mut shape,
            json!([
                {"key": "a", "value": {"id": "a"}, "headers": {"operation": "insert", "tags": ["/h1/"], "active_conditions": [false, true, false]}},
                {"key": "b", "value": {"id": "b"}, "headers": {"operation": "insert", "tags": ["1//", "/h1/"], "active_conditions": [true, true, false]}}
            ]),
        );
        let batch = apply(
            &mut shape,
            json!([{"headers": {"event": "move-out", "patterns": [{"pos": 1, "value": "h1"}]}}]),
        );
        assert_eq!(batch.removed, BTreeSet::from(["a".to_owned()]));
        assert!(shape.row("a").is_none() && shape.row("b").is_some());
    }

    #[test]
    fn move_in_reactivates_a_position_so_a_later_move_out_of_another_keeps_the_row() {
        // Given row c with tags at positions 0 and 1, position 1 inactive, when 1 moves in and 0 moves out, then c stays
        let mut shape = Shape::new();
        apply(
            &mut shape,
            json!([{"key": "c", "value": {"id": "c"}, "headers": {"operation": "insert", "tags": ["x//", "/y/"], "active_conditions": [true, false, false]}}]),
        );
        apply(
            &mut shape,
            json!([{"headers": {"event": "move-in", "patterns": [{"pos": 1, "value": "y"}]}}]),
        );
        let batch = apply(
            &mut shape,
            json!([{"headers": {"event": "move-out", "patterns": [{"pos": 0, "value": "x"}]}}]),
        );
        assert!(batch.removed.is_empty() && shape.row("c").is_some());
    }

    #[test]
    fn move_out_without_active_conditions_drops_matching_tags_until_none_remain() {
        let mut shape = Shape::new();
        apply(
            &mut shape,
            json!([{"key": "d", "value": {"id": "d"}, "headers": {"operation": "insert", "tags": ["t1", "t2"]}}]),
        );
        apply(
            &mut shape,
            json!([{"headers": {"event": "move-out", "patterns": [{"pos": 0, "value": "t1"}]}}]),
        );
        assert!(shape.row("d").is_some());
        let batch = apply(
            &mut shape,
            json!([{"headers": {"event": "move-out", "patterns": [{"pos": 0, "value": "t2"}]}}]),
        );
        assert!(batch.removed.contains("d"));
    }

    #[test]
    fn snapshot_end_bounds_follow_postgres_visibility() {
        // Given the snapshot-end message Electric 1.7.12 sends (numbers as strings)
        let mut shape = Shape::new();
        let batch = apply(
            &mut shape,
            json!([{"headers": {"control": "snapshot-end", "xmin": "100", "xmax": "110", "xip_list": ["105"]}}]),
        );
        let bounds = &batch.snapshots[0];
        assert!(bounds.contains(99) && bounds.contains(104));
        assert!(!bounds.contains(105) && !bounds.contains(110));
    }
}
