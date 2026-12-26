use super::*;

pub(crate) fn mount_type_available(data: &Value, kind: &str) -> bool {
    let daemon = &data["daemon"];
    let advertised = list(&daemon["mountTypes"]).iter().any(|candidate| {
        if kind.is_empty() {
            matches!(string(candidate), "mount" | "cmount" | "mount2")
        } else {
            candidate == kind
        }
    });
    advertised
        && (daemon["mode"] != "managed"
            || data["prereqs"]["mountBackend"]["available"] == true
            || (daemon["hostPlatform"] == "darwin" && kind == "nfsmount"))
}

pub(super) fn default_mount_type(data: &Value) -> Option<&str> {
    if mount_type_available(data, "") {
        return None;
    }
    list(&data["daemon"]["mountTypes"])
        .iter()
        .filter_map(Value::as_str)
        .find(|&kind| mount_type_available(data, kind))
}

pub(super) fn mount_types(data: &Value, selected: &str) -> Vec<(String, String)> {
    let types = &data["daemon"]["mountTypes"];
    let mut kinds = vec![""];
    kinds.extend(list(types).iter().filter_map(Value::as_str));
    if !kinds.contains(&selected) {
        kinds.push(selected);
    }
    kinds
        .into_iter()
        .map(|kind| {
            let label = match kind {
                "" => "Daemon default",
                "nfsmount" => "NFS (built-in)",
                other => other,
            };
            let disabled = types.is_array() && !mount_type_available(data, kind);
            (
                kind.into(),
                if disabled {
                    format!("{label} (unavailable)")
                } else {
                    label.into()
                },
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_mount_requires_backend_except_builtin_macos_nfs() {
        let mut data = json!({"daemon":{"mode":"managed","hostPlatform":"win32","mountTypes":["cmount","nfsmount"]}});
        assert!(!mount_type_available(&data, ""));
        assert_eq!(default_mount_type(&data), None);
        data["daemon"]["hostPlatform"] = json!("darwin");
        assert_eq!(default_mount_type(&data), Some("nfsmount"));
        data["prereqs"] = json!({"mountBackend":{"available":true}});
        assert!(mount_type_available(&data, ""));
        assert_eq!(default_mount_type(&data), None);
        data["prereqs"] = Value::Null;
        data["daemon"]["mode"] = json!("attached");
        assert!(mount_type_available(&data, "cmount"));
        assert!(!mount_type_available(&data, "mount"));
    }
    #[test]
    fn offline_saved_profile_retains_its_mount_type() {
        let data = json!({"daemon":{"state":"stopped","mode":"managed"}});
        let options = mount_types(&data, "cmount");
        assert!(
            options
                .iter()
                .any(|(id, name)| id == "cmount" && name == "cmount")
        );
    }
}
