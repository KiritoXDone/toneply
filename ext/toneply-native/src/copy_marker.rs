//! Windows may inherit the directory's indexing policy despite the creation
//! flags. Reapply the private-copy marker to the already verified writer.
use std::{
    fs::File,
    io,
    os::windows::{fs::MetadataExt, io::AsRawHandle},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_NOT_CONTENT_INDEXED,
    FILE_BASIC_INFO, FileBasicInfo, SetFileInformationByHandle,
};

pub(crate) const FLAGS: u32 = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED;

pub(crate) fn apply(file: &File) -> io::Result<()> {
    let existing = file.metadata()?.file_attributes();
    if existing & FLAGS == FLAGS {
        return Ok(());
    }
    // Zero time fields leave the corresponding timestamps unchanged.
    let info = FILE_BASIC_INFO {
        FileAttributes: (existing & !FILE_ATTRIBUTE_NORMAL) | FLAGS,
        ..Default::default()
    };
    // SAFETY: the borrowed file owns the live handle for this synchronous
    // call. FileBasicInfo takes the exact, initialized Win32 record below.
    // No user-provided path is reopened or resolved here.
    #[allow(unsafe_code)]
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileBasicInfo,
            std::ptr::from_ref(&info).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
