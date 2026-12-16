//! Splits a streamed JSON array into its top-level elements as bytes arrive.
//!
//! Electric answers with one JSON array per response. Buffering the whole body before
//! parsing (the prototype) puts the transfer and the decode in series; splitting lets the
//! follower decode element N while element N+1 is still on the wire, and flush partial
//! deltas during a first load (session readable 500 ms, ADR 0005).

/// Incremental splitter state. Holds at most one partial element.
#[derive(Debug, Default)]
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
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
#[expect(
    dead_code,
    reason = "scaffold: reached once a todo!() body that uses it is filled in"
)]
pub(crate) enum SplitError {
    #[error("the body is not a JSON array")]
    NotAnArray,
    #[error("the body ended inside an element")]
    Truncated,
}

impl ArraySplitter {
    /// Feeds one chunk; calls `element` with each complete top-level element's bytes.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
    pub(crate) fn feed(
        &mut self,
        chunk: &[u8],
        element: impl FnMut(&[u8]),
    ) -> Result<(), SplitError> {
        // TODO: a byte scanner, no allocation per element beyond `pending`:
        //   skip whitespace until '[' (else NotAnArray); then for each byte:
        //   in_string: '\\' toggles escaped; '"' when !escaped leaves the string.
        //   else: '"' enters a string; '{' or '[' depth += 1; '}' or ']' depth -= 1;
        //         ',' at depth 0 ends the element; ']' at depth 0 (outer) closes the array.
        //   Element bytes accumulate in `pending`; on its end, call element(&pending), clear.
        // A unit test feeds one body split at every byte offset and expects the same elements.
        let _ = (chunk, element);
        todo!()
    }

    /// The body ended. `Truncated` maps to `SyncFault::BodyBroken`: retry from the last offset.
    #[expect(
        dead_code,
        reason = "scaffold: reached once a todo!() body that uses it is filled in"
    )]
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
