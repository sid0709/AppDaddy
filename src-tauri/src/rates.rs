//! Turns cumulative per-process counters into growth between two samples.

use std::collections::{HashMap, HashSet};

/// `(pid, start_time)`: a reused PID is a different process.
pub type ProcessKey = (u32, u64);

pub const COUNTERS: usize = 3;

#[derive(Debug, Default)]
pub struct Counters {
    last: HashMap<ProcessKey, [u64; COUNTERS]>,
}

impl Counters {
    /// How much each counter grew since the previous call for this process.
    ///
    /// A process seen for the first time contributes its whole value only if
    /// it started while we were watching; otherwise the value is history from
    /// before monitoring began.
    pub fn advance(
        &mut self,
        key: ProcessKey,
        values: [u64; COUNTERS],
        started_while_watching: bool,
    ) -> [u64; COUNTERS] {
        match self.last.insert(key, values) {
            Some(previous) => {
                std::array::from_fn(|index| values[index].saturating_sub(previous[index]))
            }
            None if started_while_watching => values,
            None => [0; COUNTERS],
        }
    }

    pub fn retain(&mut self, live: &HashSet<ProcessKey>) {
        self.last.retain(|key, _| live.contains(key));
    }
}

#[cfg(test)]
mod tests {
    use super::Counters;

    #[test]
    fn only_growth_is_counted_and_reused_pids_start_over() {
        let mut counters = Counters::default();
        assert_eq!(counters.advance((5, 100), [1000, 10, 0], false), [0, 0, 0]);
        assert_eq!(counters.advance((5, 100), [1500, 30, 0], false), [500, 20, 0]);
        // Same PID, new start time, started while monitoring.
        assert_eq!(counters.advance((5, 200), [90, 0, 0], true), [90, 0, 0]);
        // A counter that went backwards contributes nothing.
        assert_eq!(counters.advance((5, 200), [40, 0, 0], true), [0, 0, 0]);
    }
}
