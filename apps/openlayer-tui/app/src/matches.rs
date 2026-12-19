//! What every search shares: folding case, and the walk of `n` and `N` over the matches.

/// Character by character, as the searched text is folded, so both fold alike.
pub fn folded(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

/// Where `n` and `N` start from: on the match last gone to, or between two matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum From {
    /// The cursor is still on this match.
    Match(usize),
    /// The cursor moved off it: `before` matches lie before the cursor's line, and the first one
    /// after that line is `after`.
    Between { before: usize, after: usize },
}

/// The match `count` on from `from` of `len`, or back, and whether that went past an end.
pub(crate) fn step(len: usize, from: From, forward: bool, count: u32) -> Option<(usize, bool)> {
    let last = len.checked_sub(1)?;
    let count = usize::try_from(count.max(1)).unwrap_or(usize::MAX);
    if forward {
        let next = match from {
            From::Match(at) => at + 1,
            From::Between { after, .. } => after,
        };
        let to = next.saturating_add(count - 1);
        Some((to % len, to > last))
    } else {
        let before = match from {
            From::Match(at) => at,
            From::Between { before, .. } => before,
        };
        Some(match before.checked_sub(count) {
            Some(to) => (to, false),
            None => (last - (count - before - 1) % len, true),
        })
    }
}

/// The row of a list that `n` or `N` goes to from `cursor`, where each row matches once or not.
pub(crate) fn step_rows<'a>(
    rows: impl Iterator<Item = &'a str>,
    query: &str,
    cursor: usize,
    forward: bool,
    count: Option<u32>,
) -> Option<(usize, bool)> {
    let query = folded(query);
    let found: Vec<usize> = rows
        .enumerate()
        .filter(|(_, row)| folded(row).contains(&query))
        .map(|(index, _)| index)
        .collect();
    let from = From::Between {
        before: found.partition_point(|&row| row < cursor),
        after: found.partition_point(|&row| row <= cursor),
    };
    let (at, wrapped) = step(found.len(), from, forward, count.unwrap_or(1))?;
    Some((found[at], wrapped))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_search_goes_from_row_to_row_and_wraps_at_both_ends() {
        let rows = ["Fix login", "Add tests", "Login copy", "Docs"];
        let go =
            |cursor, forward, count| step_rows(rows.into_iter(), "LOGIN", cursor, forward, count);
        // Given matches on rows 0 and 2, then n goes to the next one and N to the one before
        assert_eq!(go(0, true, None), Some((2, false)));
        assert_eq!(go(1, false, None), Some((0, false)));
        // And both go on from the other end
        assert_eq!(go(2, true, None), Some((0, true)));
        assert_eq!(go(0, false, None), Some((2, true)));
        assert_eq!(go(3, false, Some(2)), Some((0, false)));
        // And a query no row holds goes nowhere
        assert_eq!(step_rows(rows.into_iter(), "zebra", 0, true, None), None);
    }
}
