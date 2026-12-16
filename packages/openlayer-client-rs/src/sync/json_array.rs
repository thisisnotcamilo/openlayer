//! Splits a streamed JSON array into its top-level elements as bytes arrive.
//!
//! Electric answers with one JSON array per response. Buffering the whole body before
//! parsing (the prototype) puts the transfer and the decode in series; splitting lets the
//! follower decode element N while element N+1 is still on the wire, and flush partial
//! deltas during a first load (session readable 500 ms, ADR 0005).

/// Incremental splitter state. Holds at most one partial element.
#[derive(Debug, Default)]
pub(crate) struct ArraySplitter {
    /// Bytes of the element in progress.
    pending: Vec<u8>,
    depth: u32,
    in_string: bool,
    escaped: bool,
    /// Saw the outer `[`.
    opened: bool,
    /// Saw the outer `]`.
    closed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub(crate) enum SplitError {
    #[error("the body is not a JSON array")]
    NotAnArray,
    #[error("the body ended inside an element")]
    Truncated,
}

impl ArraySplitter {
    /// Feeds one chunk; calls `element` with each complete top-level element's bytes.
    pub(crate) fn feed(
        &mut self,
        chunk: &[u8],
        mut element: impl FnMut(&[u8]),
    ) -> Result<(), SplitError> {
        for &byte in chunk {
            if self.in_string {
                self.pending.push(byte);
                if self.escaped {
                    self.escaped = false;
                } else if byte == b'\\' {
                    self.escaped = true;
                } else if byte == b'"' {
                    self.in_string = false;
                }
                continue;
            }
            let whitespace = byte.is_ascii_whitespace();
            if !self.opened || self.closed {
                match byte {
                    b'[' if !self.opened => self.opened = true,
                    _ if whitespace => {}
                    _ => return Err(SplitError::NotAnArray),
                }
                continue;
            }
            match byte {
                b',' | b']' if self.depth == 0 => {
                    if !self.pending.is_empty() {
                        element(&self.pending);
                        self.pending.clear();
                    }
                    self.closed = byte == b']';
                }
                _ if whitespace && self.pending.is_empty() => {}
                _ => {
                    match byte {
                        b'"' => self.in_string = true,
                        b'{' | b'[' => self.depth += 1,
                        b'}' | b']' => self.depth = self.depth.saturating_sub(1),
                        _ => {}
                    }
                    self.pending.push(byte);
                }
            }
        }
        Ok(())
    }

    /// The body ended. `Truncated` maps to `SyncFault::BodyBroken`: retry from the last offset.
    pub(crate) fn finish(&self) -> Result<(), SplitError> {
        if self.closed {
            Ok(())
        } else if !self.opened {
            Err(SplitError::NotAnArray)
        } else {
            Err(SplitError::Truncated)
        }
    }
}

#[cfg(test)]
#[allow(
    clippy::disallowed_macros,
    reason = "test fixtures build rows and wire values as JSON"
)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn split(chunks: &[&[u8]]) -> Result<Vec<Value>, SplitError> {
        let mut splitter = ArraySplitter::default();
        let mut elements = Vec::new();
        for chunk in chunks {
            splitter.feed(chunk, |bytes| {
                elements.push(serde_json::from_slice(bytes).expect("each element is whole JSON"));
            })?;
        }
        splitter.finish()?;
        Ok(elements)
    }

    /// A body in the shape the devstack spike recorded: inserts with tags and txids, a
    /// snapshot-end with an xip list, then up-to-date, with strings that hold every byte the
    /// scanner treats specially.
    fn electric_body() -> String {
        let body = json!([
            {"headers": {"operation": "insert", "relation": ["public", "conversation_events"], "txids": [912], "tags": ["a/b"]},
             "key": "\"public\".\"conversation_events\"/\"0193a1b2-0000-7000-8000-000000000001\"",
             "value": {"id": "0193a1b2-0000-7000-8000-000000000001", "content": "{\"text\":\"a ] , } [ { \\\" \\\\ quote\"}", "created_at": "1765900000000"}},
            {"headers": {"operation": "update", "relation": ["public", "conversation_events"]},
             "key": "\"public\".\"conversation_events\"/\"0193a1b2-0000-7000-8000-000000000002\"",
             "value": {"id": "0193a1b2-0000-7000-8000-000000000002", "content": "na\u{ef}ve \u{65e5}\u{672c} \u{1D11E}\n"}},
            {"headers": {"control": "snapshot-end", "xmin": "900", "xmax": "915", "xip_list": ["903", "910"]}},
            {"headers": {"control": "up-to-date", "global_last_seen_lsn": "28710544"}}
        ]);
        // Electric pretty-prints nothing, but a proxy may; whitespace between elements must split too.
        serde_json::to_string_pretty(&body).expect("a json! value serializes")
    }

    #[test]
    fn a_body_split_at_every_byte_offset_yields_the_same_elements() {
        // Given a real-format Electric body, when it arrives in two chunks split at any byte
        // (inside strings, escapes, and multi-byte characters), then the elements are the same
        let body = electric_body();
        let whole = split(&[body.as_bytes()]).expect("the whole body splits");
        assert_eq!(whole.len(), 4);
        assert_eq!(
            whole[0]["value"]["content"],
            "{\"text\":\"a ] , } [ { \\\" \\\\ quote\"}"
        );
        for offset in 0..=body.len() {
            let (head, tail) = body.as_bytes().split_at(offset);
            assert_eq!(split(&[head, tail]), Ok(whole.clone()), "split at {offset}");
        }
    }

    #[test]
    fn a_body_fed_one_byte_at_a_time_yields_the_same_elements() {
        let body = electric_body();
        let bytes: Vec<&[u8]> = body.as_bytes().chunks(1).collect();
        assert_eq!(split(&bytes), split(&[body.as_bytes()]));
    }

    #[test]
    fn top_level_scalars_and_an_empty_array_split() {
        assert_eq!(split(&[b"[]"]), Ok(vec![]));
        assert_eq!(
            split(&[b" [1, \"a,]\" ,null,[2,[3]]] "]),
            Ok(vec![json!(1), json!("a,]"), json!(null), json!([2, [3]])])
        );
    }

    #[test]
    fn a_body_that_is_not_an_array_or_ends_early_is_an_error() {
        assert_eq!(split(&[b"{\"a\":1}"]), Err(SplitError::NotAnArray));
        assert_eq!(split(&[b""]), Err(SplitError::NotAnArray));
        assert_eq!(split(&[b"[{\"a\":"]), Err(SplitError::Truncated));
        assert_eq!(split(&[b"[1] x"]), Err(SplitError::NotAnArray));
    }
}
