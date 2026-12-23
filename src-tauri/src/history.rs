//! Per-application time series at the four resolutions the UI offers.
//!
//! Every range is 60 buckets, so memory per application is fixed. A bucket
//! holds the average of the samples that fell into it; the process count keeps
//! the latest value so changes stay visible.

use std::collections::HashMap;

use crate::model::Series;

/// Bucket width in seconds for the 1m, 15m, 1h and 24h ranges.
pub const RANGE_STEPS: [u64; 4] = [1, 15, 60, 1440];
pub const POINTS: usize = 60;

#[derive(Clone, Copy, Debug, Default)]
pub struct Point {
    pub cpu: f64,
    pub memory: f64,
    pub resident: f64,
    pub rx: Option<f64>,
    pub tx: Option<f64>,
    pub read: f64,
    pub write: f64,
    pub processes: f64,
}

#[derive(Clone, Copy, Debug, Default)]
struct Bucket {
    index: i64,
    samples: u32,
    net_samples: u32,
    cpu: f64,
    memory: f64,
    resident: f64,
    rx: f64,
    tx: f64,
    read: f64,
    write: f64,
    processes: f64,
}

impl Bucket {
    fn add(&mut self, index: i64, point: &Point) {
        if self.samples == 0 || self.index != index {
            *self = Bucket {
                index,
                ..Bucket::default()
            };
        }
        self.samples += 1;
        self.cpu += point.cpu;
        self.memory += point.memory;
        self.resident += point.resident;
        self.read += point.read;
        self.write += point.write;
        self.processes = point.processes;
        if let (Some(rx), Some(tx)) = (point.rx, point.tx) {
            self.net_samples += 1;
            self.rx += rx;
            self.tx += tx;
        }
    }
}

struct AppHistory {
    ranges: [[Bucket; POINTS]; RANGE_STEPS.len()],
    /// Time of the latest sample, in seconds since monitoring started.
    last_at: f64,
}

impl AppHistory {
    fn new() -> Self {
        Self {
            ranges: [[Bucket::default(); POINTS]; RANGE_STEPS.len()],
            last_at: f64::NEG_INFINITY,
        }
    }
}

#[derive(Default)]
pub struct History {
    apps: HashMap<String, Box<AppHistory>>,
    /// Time of the newest sample, the right edge of every chart.
    now: f64,
}

/// An app not sampled for this long has nothing left in any range.
const RETENTION_SECS: f64 = (RANGE_STEPS[3] * POINTS as u64) as f64;

fn bucket_index(at: f64, step: u64) -> i64 {
    (at / step as f64).round() as i64
}

fn slot(index: i64) -> usize {
    index.rem_euclid(POINTS as i64) as usize
}

impl History {
    /// Records one collector pass taken `at` seconds after monitoring began.
    /// `interval` is the configured sampling interval, used to tell an ordinary
    /// gap between samples from a pause.
    pub fn record<'a>(
        &mut self,
        at: f64,
        interval: f64,
        points: impl IntoIterator<Item = (&'a str, Point)>,
    ) {
        self.now = at;
        for (app_id, point) in points {
            let app = self
                .apps
                .entry(app_id.to_string())
                .or_insert_with(|| Box::new(AppHistory::new()));
            // A rate measured over the whole interval also describes the
            // buckets in between, unless the app or the monitor was away.
            let continuous = at - app.last_at <= interval * 2.0 + 1.0;
            for (range, step) in RANGE_STEPS.iter().enumerate() {
                let index = bucket_index(at, *step);
                let first = if continuous {
                    (bucket_index(app.last_at, *step) + 1).min(index)
                } else {
                    index
                };
                for filled in first.max(index - POINTS as i64 + 1)..=index {
                    app.ranges[range][slot(filled)].add(filled, &point);
                }
            }
            app.last_at = at;
        }
        self.apps.retain(|_, app| at - app.last_at <= RETENTION_SECS);
    }

    /// The last 60 buckets of one app. Empty `metrics` means all of them.
    pub fn series(&self, app_id: &str, range: usize, metrics: &[String]) -> Series {
        let range = range.min(RANGE_STEPS.len() - 1);
        let newest = bucket_index(self.now, RANGE_STEPS[range]);
        let app = self.apps.get(app_id);
        let read = |value: &dyn Fn(&Bucket) -> Option<f64>| -> Vec<Option<f64>> {
            (newest - POINTS as i64 + 1..=newest)
                .map(|index| {
                    let bucket = &app?.ranges[range][slot(index)];
                    if bucket.samples == 0 || bucket.index != index {
                        return None;
                    }
                    value(bucket)
                })
                .collect()
        };
        let average = |total: fn(&Bucket) -> f64| {
            move |bucket: &Bucket| Some(total(bucket) / f64::from(bucket.samples))
        };
        let network = |total: fn(&Bucket) -> f64| {
            move |bucket: &Bucket| {
                (bucket.net_samples > 0).then(|| total(bucket) / f64::from(bucket.net_samples))
            }
        };
        let wanted =
            |name: &str| metrics.is_empty() || metrics.iter().any(|metric| metric == name);
        let mut series = Series::default();
        if wanted("cpu") {
            series.cpu = read(&average(|bucket| bucket.cpu));
        }
        if wanted("mem") {
            series.mem = read(&average(|bucket| bucket.memory));
        }
        if wanted("rss") {
            series.rss = read(&average(|bucket| bucket.resident));
        }
        if wanted("rx") {
            series.rx = read(&network(|bucket| bucket.rx));
        }
        if wanted("tx") {
            series.tx = read(&network(|bucket| bucket.tx));
        }
        if wanted("read") {
            series.read = read(&average(|bucket| bucket.read));
        }
        if wanted("write") {
            series.write = read(&average(|bucket| bucket.write));
        }
        if wanted("count") {
            series.count = read(&|bucket: &Bucket| Some(bucket.processes));
        }
        series
    }
}

#[cfg(test)]
mod tests {
    use super::{History, Point, POINTS};

    fn point(cpu: f64) -> Point {
        Point {
            cpu,
            memory: 100.0,
            processes: 2.0,
            ..Point::default()
        }
    }

    fn cpu(history: &History, range: usize) -> Vec<Option<f64>> {
        history.series("a", range, &["cpu".to_string()]).cpu
    }

    #[test]
    fn samples_average_into_wider_buckets() {
        let mut history = History::default();
        for second in 0..5 {
            history.record(f64::from(second), 1.0, [("a", point(f64::from(second)))]);
        }
        let fine = cpu(&history, 0);
        assert_eq!(fine.len(), POINTS);
        assert_eq!(fine[POINTS - 1], Some(4.0));
        assert_eq!(fine[POINTS - 5], Some(0.0));
        assert_eq!(fine[POINTS - 6], None);
        // 15 s buckets: everything so far is one average.
        assert_eq!(cpu(&history, 1)[POINTS - 1], Some(2.0));
    }

    #[test]
    fn slow_sampling_fills_the_seconds_in_between_but_pauses_stay_empty() {
        let mut history = History::default();
        history.record(0.0, 5.0, [("a", point(1.0))]);
        history.record(5.0, 5.0, [("a", point(3.0))]);
        let fine = cpu(&history, 0);
        assert_eq!(fine[POINTS - 5..], [Some(3.0); 5]);
        history.record(60.0, 5.0, [("a", point(9.0))]);
        let fine = cpu(&history, 0);
        assert_eq!(fine[POINTS - 2], None);
        assert_eq!(fine[POINTS - 1], Some(9.0));
    }

    #[test]
    fn missing_network_data_is_not_reported_as_zero() {
        let mut history = History::default();
        history.record(0.0, 1.0, [("a", point(1.0))]);
        let series = history.series("a", 0, &[]);
        assert_eq!(series.rx[POINTS - 1], None);
        assert_eq!(series.count[POINTS - 1], Some(2.0));
    }
}
