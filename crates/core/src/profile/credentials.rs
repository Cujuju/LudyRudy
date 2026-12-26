//! Config passwords are stored only in the platform credential vault.
const UNAVAILABLE: &str = "The OS key store is unavailable.";

#[cfg(windows)]
mod platform {
    use super::UNAVAILABLE;
    use windows::{
        Win32::{Foundation::ERROR_NOT_FOUND, Security::Credentials::*},
        core::{PCWSTR, PWSTR},
    };

    fn target(key: &str) -> Vec<u16> {
        key.encode_utf16().chain([0]).collect()
    }

    pub fn read(key: &str) -> Result<Option<String>, String> {
        let target = target(key);
        let mut ptr = std::ptr::null_mut();
        // CredRead owns the allocated record until CredFree. Copy the blob before freeing.
        unsafe {
            if let Err(error) =
                CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut ptr)
            {
                if error.code() == ERROR_NOT_FOUND.to_hresult() {
                    return Ok(None);
                }
                return Err(UNAVAILABLE.into());
            }
            let record = &*ptr;
            let bytes = if record.CredentialBlobSize == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(
                    record.CredentialBlob,
                    record.CredentialBlobSize as usize,
                )
                .to_vec()
            };
            CredFree(ptr.cast());
            String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| UNAVAILABLE.into())
        }
    }

    pub fn store(key: &str, value: Option<&str>) -> Result<(), String> {
        let mut target = target(key);
        match value {
            Some(value) => {
                let mut bytes = value.as_bytes().to_owned();
                let record = CREDENTIALW {
                    Type: CRED_TYPE_GENERIC,
                    Persist: CRED_PERSIST_LOCAL_MACHINE,
                    TargetName: PWSTR(target.as_mut_ptr()),
                    CredentialBlob: bytes.as_mut_ptr(),
                    CredentialBlobSize: u32::try_from(bytes.len()).map_err(|_| UNAVAILABLE)?,
                    ..Default::default()
                };
                // The target and blob are live throughout the synchronous write.
                unsafe { CredWriteW(&record, 0) }.map_err(|_| UNAVAILABLE.into())
            }
            None => {
                match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
                    Ok(()) => Ok(()),
                    Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => Ok(()),
                    Err(_) => Err(UNAVAILABLE.into()),
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::UNAVAILABLE;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    fn command(action: &str, key: &str) -> Command {
        let mut cmd = Command::new("/usr/bin/secret-tool");
        cmd.env_remove(super::super::AUTH_ENV)
            .arg(action)
            .stderr(Stdio::null());
        if action == "store" {
            cmd.arg("--label=LudyRudy rclone configuration");
        }
        cmd.args(["application", "com.cujuju.ludyrudy", "config", key]);
        cmd
    }
    pub fn read(key: &str) -> Result<Option<String>, String> {
        let output = command("lookup", key).output().map_err(|_| UNAVAILABLE)?;
        if output.status.code() == Some(1) {
            return Ok(None);
        }
        if !output.status.success() {
            return Err(UNAVAILABLE.into());
        }
        Ok(Some(
            String::from_utf8(output.stdout)
                .map_err(|_| UNAVAILABLE)?
                .trim_end_matches('\n')
                .into(),
        ))
    }
    pub fn store(key: &str, value: Option<&str>) -> Result<(), String> {
        if value.is_none() && read(key)?.is_none() {
            return Ok(());
        }
        let mut child = command(if value.is_some() { "store" } else { "clear" }, key)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        if let Some(text) = value {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(text.as_bytes())
                .map_err(|_| UNAVAILABLE)?;
        }
        if !child.wait().map_err(|_| UNAVAILABLE)?.success() {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::UNAVAILABLE;
    use std::{
        ffi::c_void,
        ptr::{null, null_mut},
    };
    type Ref = *mut c_void;
    const SERVICE: &[u8] = b"com.cujuju.ludyrudy";
    const MISSING: i32 = -25300;

    #[link(name = "Security", kind = "framework")]
    unsafe extern "C" {
        fn SecKeychainFindGenericPassword(
            chain: Ref,
            service_len: u32,
            service: *const u8,
            account_len: u32,
            account: *const u8,
            size: *mut u32,
            bytes: *mut Ref,
            item: *mut Ref,
        ) -> i32;
        fn SecKeychainItemFreeContent(attributes: Ref, bytes: Ref) -> i32;
        fn SecKeychainAddGenericPassword(
            chain: Ref,
            service_len: u32,
            service: *const u8,
            account_len: u32,
            account: *const u8,
            len: u32,
            value: *const u8,
            item: *mut Ref,
        ) -> i32;
        fn SecKeychainItemModifyAttributesAndData(
            item: Ref,
            attrs: *const c_void,
            len: u32,
            value: *const u8,
        ) -> i32;
        fn SecKeychainItemDelete(item: Ref) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(item: Ref);
    }

    struct Item(Ref);
    impl Drop for Item {
        fn drop(&mut self) {
            unsafe { CFRelease(self.0) }
        }
    }
    fn find(key: &str) -> Result<Option<(Item, String)>, String> {
        let (mut item, mut len, mut data) = (null_mut(), 0, null_mut());
        unsafe {
            let result = SecKeychainFindGenericPassword(
                null_mut(),
                SERVICE.len() as u32,
                SERVICE.as_ptr(),
                key.len() as u32,
                key.as_ptr(),
                &mut len,
                &mut data,
                &mut item,
            );
            if result == MISSING {
                return Ok(None);
            }
            if result != 0 {
                return Err(UNAVAILABLE.into());
            }
            let item = Item(item);
            let bytes = if len > 0 {
                std::slice::from_raw_parts(data.cast::<u8>(), len as usize).to_vec()
            } else {
                Vec::new()
            };
            SecKeychainItemFreeContent(null_mut(), data);
            Ok(Some((
                item,
                String::from_utf8(bytes).map_err(|_| UNAVAILABLE)?,
            )))
        }
    }
    pub fn read(key: &str) -> Result<Option<String>, String> {
        Ok(find(key)?.map(|(_, v)| v))
    }
    pub fn store(key: &str, value: Option<&str>) -> Result<(), String> {
        let result = unsafe {
            match (find(key)?, value) {
                (None, None) => 0,
                (None, Some(v)) => SecKeychainAddGenericPassword(
                    null_mut(),
                    SERVICE.len() as u32,
                    SERVICE.as_ptr(),
                    key.len() as u32,
                    key.as_ptr(),
                    v.len() as u32,
                    v.as_ptr(),
                    null_mut(),
                ),
                (Some((item, _)), None) => SecKeychainItemDelete(item.0),
                (Some((item, _)), Some(v)) => SecKeychainItemModifyAttributesAndData(
                    item.0,
                    null(),
                    v.len() as u32,
                    v.as_ptr(),
                ),
            }
        };
        if result == 0 {
            Ok(())
        } else {
            Err(UNAVAILABLE.into())
        }
    }
}

pub(super) use platform::{read, store};
