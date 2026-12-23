//! `Info.plist` reading, and the list of installed applications.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::collectors::sort_installed;
use crate::identity::BundleMeta;
use crate::identity::macos::{BundleCatalog, display_name};
use crate::model::InstalledApp;

#[derive(Default)]
pub struct PlistBundleCatalog {
    cache: RefCell<HashMap<PathBuf, Option<BundleMeta>>>,
}

impl BundleCatalog for PlistBundleCatalog {
    fn lookup(&self, bundle_path: &Path) -> Option<BundleMeta> {
        if let Some(cached) = self.cache.borrow().get(bundle_path) {
            return cached.clone();
        }
        let meta = read_bundle_meta(bundle_path);
        self.cache
            .borrow_mut()
            .insert(bundle_path.to_path_buf(), meta.clone());
        meta
    }
}

fn read_bundle_meta(bundle_path: &Path) -> Option<BundleMeta> {
    let value = plist::Value::from_file(bundle_path.join("Contents/Info.plist")).ok()?;
    let dict = value.as_dictionary()?;
    let text = |key: &str| {
        dict.get(key)
            .and_then(plist::Value::as_string)
            .filter(|value| !value.is_empty())
    };
    // The keys are booleans in most bundles and the strings "1" in some.
    let flag = |key: &str| match dict.get(key) {
        Some(plist::Value::Boolean(value)) => *value,
        Some(plist::Value::String(value)) => value == "1" || value.eq_ignore_ascii_case("yes"),
        Some(plist::Value::Integer(value)) => value.as_signed() == Some(1),
        _ => false,
    };
    Some(BundleMeta {
        bundle_id: text("CFBundleIdentifier")?.to_string(),
        name: text("CFBundleDisplayName")
            .or_else(|| text("CFBundleName"))
            .unwrap_or_default()
            .to_string(),
        background: flag("LSUIElement") || flag("LSBackgroundOnly"),
    })
}

/// Applications a person can launch, including ones that are not running.
pub fn installed_apps() -> Vec<InstalledApp> {
    let mut roots = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Cryptexes/App/System/Applications"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(Path::new(&home).join("Applications"));
    }
    let catalog = PlistBundleCatalog::default();
    let mut apps = Vec::new();
    for root in roots {
        scan(&root, 1, &catalog, &mut apps);
    }
    sort_installed(apps)
}

fn scan(folder: &Path, depth: u8, catalog: &PlistBundleCatalog, apps: &mut Vec<InstalledApp>) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) == Some("app") {
            if let Some(meta) = catalog.lookup(&path).filter(|meta| !meta.background) {
                apps.push(InstalledApp {
                    name: display_name(&path, Some(&meta)),
                    id: meta.bundle_id,
                });
            }
        } else if depth > 0 && path.is_dir() {
            scan(&path, depth - 1, catalog, apps);
        }
    }
}
