use super::*;
impl Desktop {
    pub(crate) fn logo(&self, kind: &str, side: f32) -> AnyElement {
        if kind == "sftp" {
            return icon("terminal", side, self.theme.secondary).into_any_element();
        }
        let name = match kind {
            "google photos" | "googlephotos" => "google-photos",
            "google cloud storage" | "googlecloudstorage" => "google-cloud-storage",
            "azureblob" | "azurefiles" => "azure",
            "tardigrade" => "storj",
            _ => kind,
        };
        if matches!(
            name,
            "azure"
                | "b2"
                | "box"
                | "cloudinary"
                | "drive"
                | "dropbox"
                | "filen"
                | "filescom"
                | "google-cloud-storage"
                | "google-photos"
                | "hdfs"
                | "huaweidrive"
                | "iclouddrive"
                | "internetarchive"
                | "kdrive"
                | "mailru"
                | "mega"
                | "netstorage"
                | "onedrive"
                | "oracleobjectstorage"
                | "pcloud"
                | "premiumizeme"
                | "protondrive"
                | "s3"
                | "seafile"
                | "sharefile"
                | "storj"
                | "swift"
                | "yandex"
                | "zoho"
        ) {
            return provider(name, side, self.scale).into_any_element();
        }
        icon(
            match kind {
                "crypt" => "lock-keyhole",
                "local" => "hard-drive",
                _ => "folder-open",
            },
            side,
            self.theme.accent_light,
        )
        .into_any_element()
    }
}
