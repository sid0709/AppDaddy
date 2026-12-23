//! Who signed a bundle or executable, from the Security framework.

use std::path::Path;

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_foundation::url::{CFURL, CFURLRef};

use crate::collectors::Signature;

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecCodeInfoCertificates: CFStringRef;
    static kSecCodeInfoTeamIdentifier: CFStringRef;
    static kSecCodeInfoIdentifier: CFStringRef;
    static kSecCodeInfoFlags: CFStringRef;
    fn SecStaticCodeCreateWithPath(path: CFURLRef, flags: u32, code: *mut CFTypeRef) -> i32;
    fn SecCodeCopySigningInformation(
        code: CFTypeRef,
        flags: u32,
        information: *mut CFDictionaryRef,
    ) -> i32;
    fn SecCertificateCopySubjectSummary(certificate: CFTypeRef) -> CFStringRef;
}

const SIGNING_INFORMATION: u32 = 1 << 1;
const ADHOC_FLAG: i64 = 0x0002;

/// Reads the signature's description. This does not re-validate every sealed
/// file, which would take seconds for large apps.
pub fn read_signature(path: &Path) -> Signature {
    let Some(info) = signing_information(path) else {
        return Signature::default();
    };
    // SAFETY: the keys are constant CFStrings owned by Security.
    let (certificates_key, team_key, identifier_key, flags_key) = unsafe {
        (
            CFString::wrap_under_get_rule(kSecCodeInfoCertificates),
            CFString::wrap_under_get_rule(kSecCodeInfoTeamIdentifier),
            CFString::wrap_under_get_rule(kSecCodeInfoIdentifier),
            CFString::wrap_under_get_rule(kSecCodeInfoFlags),
        )
    };
    // Unsigned code yields a dictionary without an identifier.
    if info.find(&identifier_key).is_none() {
        return Signature::default();
    }
    let flags = info
        .find(&flags_key)
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|value| value.to_i64())
        .unwrap_or(0);
    let team = info
        .find(&team_key)
        .and_then(|value| value.downcast::<CFString>())
        .map(|value| value.to_string());
    let publisher = info.find(&certificates_key).and_then(|value| {
        // SAFETY: the value under this key is a CFArray of certificates.
        let chain: CFArray<CFType> = unsafe {
            CFArray::wrap_under_get_rule(value.as_CFTypeRef().cast::<_>())
        };
        let leaf = chain.get(0)?;
        // SAFETY: `leaf` is a SecCertificateRef; the result is +1 retained.
        let summary = unsafe { SecCertificateCopySubjectSummary(leaf.as_CFTypeRef()) };
        if summary.is_null() {
            return None;
        }
        // SAFETY: ownership transfers to the wrapper.
        let summary = unsafe { CFString::wrap_under_create_rule(summary) };
        Some(publisher_name(&summary.to_string()))
    });
    Signature {
        signed: true,
        adhoc: flags & ADHOC_FLAG != 0 && publisher.is_none(),
        publisher,
        team,
    }
}

fn signing_information(path: &Path) -> Option<CFDictionary<CFString, CFType>> {
    let url = CFURL::from_path(path, path.is_dir())?;
    let mut code: CFTypeRef = std::ptr::null();
    // SAFETY: `code` receives a +1 retained static code object on success.
    let status =
        unsafe { SecStaticCodeCreateWithPath(url.as_concrete_TypeRef(), 0, &mut code) };
    if status != 0 || code.is_null() {
        return None;
    }
    // SAFETY: ownership transfers to the wrapper, which releases it.
    let code = unsafe { CFType::wrap_under_create_rule(code) };
    let mut information: CFDictionaryRef = std::ptr::null();
    // SAFETY: `information` receives a +1 retained dictionary on success.
    let status = unsafe {
        SecCodeCopySigningInformation(code.as_CFTypeRef(), SIGNING_INFORMATION, &mut information)
    };
    if status != 0 || information.is_null() {
        return None;
    }
    // SAFETY: ownership transfers to the wrapper.
    Some(unsafe { CFDictionary::wrap_under_create_rule(information) })
}

/// Turns a certificate subject into the name a person would recognise.
fn publisher_name(summary: &str) -> String {
    // The OS signs its own binaries as "Software Signing", or since macOS 27
    // "macOS Software Signing".
    if summary.ends_with("Software Signing") {
        return "Apple".to_string();
    }
    if summary == "Apple Mac OS Application Signing" {
        return "Mac App Store".to_string();
    }
    if let Some(rest) = summary.strip_prefix("Developer ID Application: ") {
        let name = rest.rsplit_once(" (").map_or(rest, |(name, _)| name);
        return name.to_string();
    }
    if summary.starts_with("Apple Development: ") || summary.starts_with("Mac Developer: ") {
        return "development certificate".to_string();
    }
    summary.to_string()
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{publisher_name, read_signature};

    #[test]
    fn developer_id_subjects_become_company_names() {
        assert_eq!(
            publisher_name("Developer ID Application: Google LLC (EQHXZ8M8AV)"),
            "Google LLC"
        );
        assert_eq!(publisher_name("Software Signing"), "Apple");
        assert_eq!(publisher_name("macOS Software Signing"), "Apple");
    }

    #[test]
    fn a_system_binary_is_signed_by_apple() {
        let signature = read_signature(Path::new("/bin/ls"));
        assert!(signature.signed);
        assert_eq!(signature.publisher.as_deref(), Some("Apple"));
    }
}
