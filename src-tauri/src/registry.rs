//! Remembers who belonged to what, keeps attributions stable when the
//! evidence for them disappears, and reports lifecycle changes.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::identity::{AppIdentity, ProcessInput, Source};
use crate::model::{AppKind, Event, EventKind};
use crate::rates::ProcessKey;

const EVENT_CAP: usize = 200;
/// The first passes only establish what is already running.
const PRIMING_PASSES: u32 = 3;

/// One process after attribution, as the registry needs it.
pub struct Observed<'a> {
    pub key: ProcessKey,
    pub parent_pid: Option<u32>,
    /// The parent has exited.
    pub parent_lost: bool,
    pub name: &'a str,
    pub identity: &'a AppIdentity,
}

struct Tracked {
    name: String,
    identity: AppIdentity,
    parent_lost: bool,
}

#[derive(Default)]
pub struct Registry {
    live: HashMap<ProcessKey, Tracked>,
    known_apps: HashSet<String>,
    events: VecDeque<Event>,
    next_event: u64,
    passes: u32,
}

impl Registry {
    /// Keeps a process with its app after the link that put it there is gone:
    /// a tool whose parent shell exited is still the same app's tool.
    pub fn stabilise(&self, processes: &[ProcessInput], identities: &mut [AppIdentity]) {
        let present: HashSet<String> = identities
            .iter()
            .filter(|identity| !identity.source.is_weak())
            .map(|identity| identity.app_id.clone())
            .collect();
        for (process, identity) in processes.iter().zip(identities.iter_mut()) {
            if !identity.source.is_weak() {
                continue;
            }
            if let Some(previous) = self.live.get(&(process.pid, process.start_time))
                && previous.identity.source.is_inherited()
                && present.contains(&previous.identity.app_id)
            {
                *identity = previous.identity.clone();
            }
        }
    }

    pub fn update(&mut self, observed: &[Observed<'_>], platform: &str, at_ms: u64) {
        self.passes = self.passes.saturating_add(1);
        let primed = self.passes > PRIMING_PASSES;

        let mut counts: HashMap<&str, usize> = HashMap::new();
        for process in observed {
            *counts.entry(&process.identity.app_id).or_default() += 1;
        }

        let mut next = HashMap::with_capacity(observed.len());
        let mut pending = Vec::new();
        for process in observed {
            let identity = process.identity;
            let lost = match self.live.get(&process.key) {
                Some(previous) => {
                    let regrouped = previous.identity.app_id != identity.app_id
                        && identity.kind != AppKind::System;
                    if regrouped {
                        pending.push((
                            EventKind::Regrouped,
                            format!(
                                "{} moved from {} to {} after {}",
                                process.name,
                                previous.identity.name,
                                identity.name,
                                reason(identity.source)
                            ),
                            process.key.0,
                        ));
                    }
                    if process.parent_lost && !previous.parent_lost && identity.kind != AppKind::System {
                        pending.push((
                            EventKind::Orphaned,
                            orphaned_text(process.name, identity, platform),
                            process.key.0,
                        ));
                    }
                    process.parent_lost
                }
                None => {
                    if identity.kind != AppKind::System {
                        // Only the first process of a new app announces it.
                        let new_app = self.known_apps.insert(identity.app_id.clone())
                            && identity.kind != AppKind::Orphan;
                        pending.push(arrival(process, new_app));
                    }
                    process.parent_lost
                }
            };
            next.insert(
                process.key,
                Tracked {
                    name: process.name.to_string(),
                    identity: identity.clone(),
                    parent_lost: lost,
                },
            );
        }

        for (key, previous) in &self.live {
            if next.contains_key(key) || previous.identity.kind == AppKind::System {
                continue;
            }
            let app = &previous.identity.name;
            let text = match counts.get(previous.identity.app_id.as_str()) {
                Some(1) => format!("{} exited; {app} now has 1 process", previous.name),
                Some(left) => format!("{} exited; {app} now has {left} processes", previous.name),
                None => format!("{} exited; {app} is no longer running", previous.name),
            };
            pending.push((EventKind::Exited, text, key.0));
        }

        for process in observed {
            self.known_apps.insert(process.identity.app_id.clone());
        }
        self.live = next;
        if primed {
            for (kind, text, pid) in pending {
                self.push(kind, text, pid, at_ms);
            }
        }
    }

    fn push(&mut self, kind: EventKind, text: String, pid: u32, at_ms: u64) {
        self.next_event += 1;
        self.events.push_back(Event {
            id: self.next_event,
            at_ms,
            kind,
            text,
            pid,
        });
        while self.events.len() > EVENT_CAP {
            self.events.pop_front();
        }
    }

    /// Newest first.
    pub fn events(&self) -> Vec<Event> {
        self.events.iter().rev().cloned().collect()
    }
}

fn arrival(process: &Observed<'_>, new_app: bool) -> (EventKind, String, u32) {
    let identity = process.identity;
    let name = process.name;
    let app = &identity.name;
    let pid = process.key.0;
    if identity.kind == AppKind::Orphan {
        let text = format!("{name} appeared with no identifiable owner; kept in {app} for review");
        return (EventKind::Spawned, text, pid);
    }
    if identity.source == Source::Responsible && process.parent_pid == Some(1) {
        let text = format!(
            "{name} attributed to {app} via responsible process (its parent is launchd)"
        );
        return (EventKind::Identified, text, pid);
    }
    if new_app {
        let text = format!("New application resolved: {app} via {}", identity.source.describe());
        return (EventKind::Identified, text, pid);
    }
    let text = match identity.source {
        Source::Path => format!("{name} started"),
        source => format!("{name} started and joined {app} via {}", source.describe()),
    };
    (EventKind::Spawned, text, pid)
}

fn reason(source: Source) -> &'static str {
    match source {
        Source::ParentChain => "its parent was resolved",
        Source::Responsible => "its responsible process was resolved",
        Source::Signature => "its code signature was read",
        _ => "its identity was resolved",
    }
}

fn orphaned_text(name: &str, identity: &AppIdentity, platform: &str) -> String {
    let how = if platform == "win" {
        "parent pid exited"
    } else {
        "reparented to launchd"
    };
    if identity.kind == AppKind::Orphan {
        format!("{name} lost its parent ({how}); kept in {} for review", identity.name)
    } else {
        format!("{name} lost its parent ({how}); still counted in {}", identity.name)
    }
}

#[cfg(test)]
mod tests {
    use super::{Observed, Registry};
    use crate::identity::{AppIdentity, ProcessInput, Source, orphan_identity};
    use crate::model::{AppKind, EventKind};

    fn app(source: Source) -> AppIdentity {
        AppIdentity {
            app_id: "com.example.editor".to_string(),
            name: "Editor".to_string(),
            kind: AppKind::Bundle,
            source,
            bundle_id: None,
            bundle_path: None,
        }
    }

    fn observed(pid: u32, identity: &AppIdentity, parent_lost: bool) -> Observed<'_> {
        Observed {
            key: (pid, 1),
            parent_pid: Some(if parent_lost { 1 } else { 10 }),
            parent_lost,
            name: "node",
            identity,
        }
    }

    #[test]
    fn a_tool_stays_with_its_app_after_its_parent_exits() {
        let child = app(Source::ParentChain);
        let main = app(Source::RunningApp);
        let mut registry = Registry::default();
        for _ in 0..4 {
            registry.update(&[observed(2, &main, false), observed(3, &child, false)], "mac", 0);
        }
        let processes = [
            ProcessInput { pid: 2, start_time: 1, ..ProcessInput::default() },
            ProcessInput { pid: 3, start_time: 1, ..ProcessInput::default() },
        ];
        let mut identities = [main.clone(), orphan_identity()];
        registry.stabilise(&processes, &mut identities);
        assert_eq!(identities[1].app_id, "com.example.editor");

        registry.update(&[observed(2, &main, false), observed(3, &identities[1], true)], "mac", 5);
        let events = registry.events();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, EventKind::Orphaned);
        assert!(events[0].text.contains("still counted in Editor"));
    }

    #[test]
    fn priming_is_silent_and_exits_report_what_is_left() {
        let main = app(Source::RunningApp);
        let mut registry = Registry::default();
        for _ in 0..3 {
            registry.update(&[observed(2, &main, false), observed(3, &main, false)], "mac", 0);
        }
        assert!(registry.events().is_empty());
        registry.update(&[observed(2, &main, false), observed(3, &main, false)], "mac", 1);
        registry.update(&[observed(2, &main, false)], "mac", 2);
        assert_eq!(registry.events()[0].text, "node exited; Editor now has 1 process");
    }
}
