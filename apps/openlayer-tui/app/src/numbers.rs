//! Line numbers: what `:set` chooses and what a margin shows (prototype ADR-53). A number counts
//! the stops `j` and `k` move by, so `5j` lands on the row that reads 5.

/// Vim's `number` and `relativenumber`. Both on, as at start, is its hybrid: the cursor line's
/// own number, and the distance to the cursor elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Numbers {
    pub absolute: bool,
    pub relative: bool,
}

impl Default for Numbers {
    fn default() -> Self {
        Self {
            absolute: true,
            relative: true,
        }
    }
}

impl Numbers {
    /// The numbers after `:set words`, or the first word that names no option. `no` turns an
    /// option off, and `inv` or `!` flips it, as in vim.
    pub fn set(mut self, words: &str) -> Result<Self, String> {
        for word in words.split_whitespace() {
            let (name, value): (_, fn(bool) -> bool) =
                if let Some(name) = word.strip_suffix('!').or(word.strip_prefix("inv")) {
                    (name, |on| !on)
                } else if let Some(name) = word.strip_prefix("no") {
                    (name, |_| false)
                } else {
                    (word, |_| true)
                };
            let option = match name {
                "nu" | "number" => &mut self.absolute,
                "rnu" | "relativenumber" => &mut self.relative,
                _ => return Err(word.to_owned()),
            };
            *option = value(*option);
        }
        Ok(self)
    }

    pub fn shown(self) -> bool {
        self.absolute || self.relative
    }

    /// Columns that hold the numbers of `count` lines: three, or as many as the last one needs.
    pub fn columns(count: usize) -> u16 {
        let digits = count.checked_ilog10().map_or(1, |log| log + 1);
        u16::try_from(digits.max(3)).unwrap_or(u16::MAX)
    }

    /// The number of line `index`, from 0, with the cursor on line `cursor`, in `columns`. In
    /// hybrid mode the cursor line's number sits on the left, so it reads apart from the rest.
    pub fn label(self, index: usize, cursor: usize, columns: u16) -> String {
        let columns = usize::from(columns);
        match (self.absolute, self.relative) {
            (false, false) => " ".repeat(columns),
            (true, true) if index == cursor => format!("{:<columns$}", index + 1),
            (true, false) => format!("{:>columns$}", index + 1),
            (_, true) => format!("{:>columns$}", index.abs_diff(cursor)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(absolute: bool, relative: bool) -> Numbers {
        Numbers { absolute, relative }
    }

    #[test]
    fn set_takes_vims_forms_of_both_options_and_names_a_word_it_does_not_know() {
        let set = |words| Numbers::default().set(words);
        assert_eq!(set("nonu"), Ok(numbers(false, true)));
        assert_eq!(set("nornu"), Ok(numbers(true, false)));
        assert_eq!(set("nonu nornu"), Ok(numbers(false, false)));
        assert_eq!(set("nu! rnu!"), Ok(numbers(false, false)));
        assert_eq!(numbers(false, false).set("nu rnu"), Ok(numbers(true, true)));
        assert_eq!(set("norelativenumber invnumber"), Ok(numbers(false, false)));
        assert_eq!(set("nonu wrap"), Err("wrap".to_owned()));
    }

    #[test]
    fn labels_follow_vim_in_each_mode() {
        let row = |numbers: Numbers| -> Vec<String> {
            (8..11).map(|index| numbers.label(index, 9, 3)).collect()
        };
        assert_eq!(row(numbers(true, true)), ["  1", "10 ", "  1"]);
        assert_eq!(row(numbers(false, true)), ["  1", "  0", "  1"]);
        assert_eq!(row(numbers(true, false)), ["  9", " 10", " 11"]);
        assert_eq!(row(numbers(false, false)), ["   ", "   ", "   "]);
    }

    #[test]
    fn three_columns_hold_999_lines_and_each_digit_more_adds_one() {
        assert_eq!([0, 1, 999].map(Numbers::columns), [3, 3, 3]);
        assert_eq!([1000, 9999, 10_000].map(Numbers::columns), [4, 4, 5]);
    }
}
