package cn.toside.music.mobile.utils;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import android.util.Log;

import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Saves a copy without replacing existing files or taking ownership of the source. */
final class DownloadFiles {
  private static final String TAG = "DownloadFiles";
  private static final int MAX_NAMES = 10000;

  private DownloadFiles() {}

  static final class Result {
    final String path;
    final String fileName;

    Result(String path, String fileName) {
      this.path = path;
      this.fileName = fileName;
    }
  }

  static String getDirectory(Context context) throws IOException {
    return getDefaultDirectory(context).getAbsolutePath();
  }

  static Result save(Context context, String tempPath, String fileName, String mimeType,
                     String directory) throws Exception {
    requireFileName(fileName);
    File source = getSource(tempPath);
    String type = mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType;
    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(type)) {
      throw new IOException("A download must be a file, not a directory");
    }
    if (directory != null && !directory.isEmpty()) {
      Uri uri = Uri.parse(directory);
      if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
        return saveToTree(context, source, fileName, type, uri);
      }
      // Allow the path returned by getDownloadDirectory, never arbitrary storage paths.
      File selected = new File(directory);
      if (!selected.isAbsolute()
          || !selected.getCanonicalFile().equals(getDefaultDirectory(context))) {
        throw new IOException("Choose a SAF directory or use the default app Music directory");
      }
    }
    Result result = saveToPrivateDirectory(source, fileName, getDefaultDirectory(context));
    // A scan is best effort; it must not turn a completed save into a failed download.
    try {
      MediaScannerConnection.scanFile(context, new String[]{result.path}, new String[]{type}, null);
    } catch (RuntimeException e) {
      Log.w(TAG, "Could not scan the saved download", e);
    }
    return result;
  }

  private static File getDefaultDirectory(Context context) throws IOException {
    File directory = context.getExternalFilesDir(Environment.DIRECTORY_MUSIC);
    if (directory == null) {
      throw new IOException("App Music storage is unavailable; choose a SAF directory");
    }
    if (!directory.isDirectory() && !directory.mkdirs()) {
      throw new IOException("Could not create the app Music directory");
    }
    return directory.getCanonicalFile();
  }

  private static File getSource(String tempPath) throws IOException {
    if (tempPath == null || tempPath.isEmpty()) {
      throw new IOException("A local temporary download file is required");
    }
    Uri uri = Uri.parse(tempPath);
    String path = tempPath;
    if (uri.getScheme() != null) {
      if (!ContentResolver.SCHEME_FILE.equals(uri.getScheme())
          || (uri.getAuthority() != null && !uri.getAuthority().isEmpty())
          || uri.getQuery() != null || uri.getFragment() != null) {
        throw new IOException("Download source must be a local file path");
      }
      path = uri.getPath();
    }
    if (path == null || !new File(path).isAbsolute()) {
      throw new IOException("Download source must be an absolute local file path");
    }
    File source = new File(path).getCanonicalFile();
    if (!source.isFile() || source.length() == 0) {
      throw new IOException("Temporary download file is missing or empty");
    }
    return source;
  }

  private static void requireFileName(String name) throws IOException {
    if (name == null || name.trim().isEmpty() || ".".equals(name) || "..".equals(name)
        || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) {
      throw new IOException("Download file name must be a single basename");
    }
    for (int index = 0; index < name.length(); index++) {
      if (Character.isISOControl(name.charAt(index))) {
        throw new IOException("Download file name contains control characters");
      }
    }
  }

  private static String numberedName(String name, int index) {
    if (index == 0) return name;
    int dot = name.lastIndexOf('.');
    String suffix = " (" + index + ")";
    return dot > 0 ? name.substring(0, dot) + suffix + name.substring(dot) : name + suffix;
  }

  private static FileDescriptor openNewFile(File target) throws ErrnoException {
    // Keep the descriptor from exclusive creation: never reopen a path that could change.
    return Os.open(target.getAbsolutePath(),
      OsConstants.O_WRONLY | OsConstants.O_CREAT | OsConstants.O_EXCL | OsConstants.O_NOFOLLOW,
      0600);
  }

  private static Result saveToPrivateDirectory(File source, String name, File directory)
      throws Exception {
    File temporary = new File(directory, ".lx-download-" + UUID.randomUUID() + ".part");
    FileDescriptor descriptor = openNewFile(temporary);
    StructStat ownedTemporary = null;
    try {
      try (FileOutputStream output = new FileOutputStream(descriptor)) {
        ownedTemporary = Os.fstat(descriptor);
        copy(source, output);
        output.getFD().sync();
      } finally {
        // Android FileOutputStream(FileDescriptor) borrows the fd opened by Os.open.
        if (descriptor.valid()) Os.close(descriptor);
      }
      // Reserve a final name only after the complete audio has been written and synced.
      return publishPrivateFile(temporary, ownedTemporary, name, directory);
    } finally {
      // After publication the temporary path is gone. Never remove the final saved file.
      removeOwnedFile(temporary, ownedTemporary);
    }
  }

  private static Result publishPrivateFile(File temporary, StructStat ownedTemporary,
                                           String name, File directory) throws Exception {
    for (int index = 0; index < MAX_NAMES; index++) {
      File target = new File(directory, numberedName(name, index));
      FileDescriptor descriptor;
      try {
        descriptor = openNewFile(target);
      } catch (ErrnoException e) {
        if (e.errno == OsConstants.EEXIST) continue;
        throw e;
      }
      StructStat ownedReservation = null;
      boolean saved = false;
      try {
        try {
          ownedReservation = Os.fstat(descriptor);
        } finally {
          if (descriptor.valid()) Os.close(descriptor);
        }
        if (!isOwnedFile(temporary, ownedTemporary) || !isOwnedFile(target, ownedReservation)) {
          throw new IOException("Download publication path changed unexpectedly");
        }
        Result result = new Result(target.getAbsolutePath(), target.getName());
        // Same directory, replacing only our exclusive reservation; no copy fallback.
        Os.rename(temporary.getAbsolutePath(), target.getAbsolutePath());
        saved = true;
        return result;
      } finally {
        if (!saved) removeOwnedFile(target, ownedReservation);
      }
    }
    throw new IOException("Too many downloads have the same file name");
  }

  private static boolean isOwnedFile(File target, StructStat ownedFile) throws ErrnoException {
    if (ownedFile == null) return false;
    StructStat current = Os.lstat(target.getAbsolutePath());
    return current.st_dev == ownedFile.st_dev && current.st_ino == ownedFile.st_ino
      && OsConstants.S_ISREG(current.st_mode);
  }

  private static void removeOwnedFile(File target, StructStat ownedFile) {
    if (ownedFile == null) return;
    try {
      if (isOwnedFile(target, ownedFile)) Os.remove(target.getAbsolutePath());
    } catch (ErrnoException e) {
      if (e.errno != OsConstants.ENOENT) Log.w(TAG, "Could not remove incomplete download", e);
    }
  }

  // Serialize SAF exports so concurrent tasks cannot make decisions from the same stale directory snapshot.
  private static synchronized Result saveToTree(Context context, File source, String name, String type,
                                   Uri tree) throws Exception {
    List<String> segments = tree.getPathSegments();
    if (!DocumentsContract.isTreeUri(tree) || tree.getAuthority() == null
        || tree.getAuthority().isEmpty() || tree.getQuery() != null || tree.getFragment() != null) {
      throw new IOException("Download directory must be a SAF tree URI");
    }
    String treeId = DocumentsContract.getTreeDocumentId(tree);
    // DocumentFile.fromTreeUri (used by the folder picker) returns the root document
    // form /tree/id/document/id. Accept only that same root, not an arbitrary child.
    if (treeId.isEmpty() || !(segments.size() == 2 || (segments.size() == 4
        && "document".equals(segments.get(2)) && treeId.equals(segments.get(3))))) {
      throw new IOException("Download directory must be a SAF tree root");
    }
    tree = DocumentsContract.buildTreeDocumentUri(tree.getAuthority(), treeId);
    ContentResolver resolver = context.getContentResolver();
    Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, treeId);
    if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(readDocument(resolver, parent).mimeType)) {
      throw new IOException("The chosen SAF directory is unavailable");
    }
    Set<String> existingIds = new HashSet<>();
    Set<String> existingNames = new HashSet<>();
    Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, treeId);
    try (Cursor cursor = resolver.query(children, new String[]{
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
    }, null, null, null)) {
      if (cursor == null) throw new IOException("Could not read the chosen SAF directory");
      while (cursor.moveToNext()) {
        existingIds.add(cursor.getString(0));
        existingNames.add(cursor.getString(1));
      }
    }
    String candidate = null;
    for (int index = 0; index < MAX_NAMES; index++) {
      String next = numberedName(name, index);
      if (!existingNames.contains(next)) {
        candidate = next;
        break;
      }
    }
    if (candidate == null) throw new IOException("Too many downloads have the same file name");

    // SAF providers do not all support atomic rename. This new document may be visible
    // while copying; a failed write removes only this created file, never the tree.
    // DocumentsContract creates a new document; providers may adjust the display name.
    Uri created = DocumentsContract.createDocument(resolver, parent, type, candidate);
    if (created == null) throw new IOException("Could not create a download in the SAF directory");
    if (!ContentResolver.SCHEME_CONTENT.equals(created.getScheme())
        || !tree.getAuthority().equals(created.getAuthority())
        || !DocumentsContract.isDocumentUri(context, created)) {
      throw new IOException("SAF provider did not return a new file document");
    }
    String createdId = DocumentsContract.getDocumentId(created);
    if (treeId.equals(createdId) || existingIds.contains(createdId)) {
      // Do not open or delete a provider response that points at a pre-existing document.
      throw new IOException("SAF provider returned an existing document");
    }
    boolean saved = false;
    try {
      DocumentInfo info = readDocument(resolver, created);
      if (DocumentsContract.Document.MIME_TYPE_DIR.equals(info.mimeType)) {
        throw new IOException("SAF provider returned a directory instead of a file");
      }
      ParcelFileDescriptor descriptor = resolver.openFileDescriptor(created, "w");
      if (descriptor == null) throw new IOException("Could not open the new SAF document");
      try (ParcelFileDescriptor.AutoCloseOutputStream output =
             new ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) {
        copy(source, output);
        syncIfPossible(output.getFD());
      }
      saved = true;
      return new Result(created.toString(), info.name == null || info.name.isEmpty() ? candidate : info.name);
    } finally {
      if (!saved) removeCreatedDocument(resolver, created);
    }
  }

  private static final class DocumentInfo {
    final String name;
    final String mimeType;

    DocumentInfo(String name, String mimeType) {
      this.name = name;
      this.mimeType = mimeType;
    }
  }

  private static DocumentInfo readDocument(ContentResolver resolver, Uri uri) throws IOException {
    try (Cursor cursor = resolver.query(uri, new String[]{
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
    }, null, null, null)) {
      if (cursor == null || !cursor.moveToFirst()) {
        throw new IOException("Could not read the SAF document");
      }
      return new DocumentInfo(cursor.getString(0), cursor.getString(1));
    }
  }

  private static void removeCreatedDocument(ContentResolver resolver, Uri created) {
    try {
      // Never delete a directory, even if a provider returned an unexpected URI or type.
      String type = readDocument(resolver, created).mimeType;
      if (type != null && !DocumentsContract.Document.MIME_TYPE_DIR.equals(type)) {
        if (!DocumentsContract.deleteDocument(resolver, created)) {
          Log.w(TAG, "Could not remove incomplete SAF download");
        }
      }
    } catch (Exception e) {
      Log.w(TAG, "Could not remove incomplete SAF download", e);
    }
  }

  private static void syncIfPossible(FileDescriptor descriptor) throws ErrnoException {
    try {
      Os.fsync(descriptor);
    } catch (ErrnoException e) {
      // Cloud/document providers may supply a pipe that cannot be fsynced.
      if (e.errno != OsConstants.EINVAL && e.errno != OsConstants.ESPIPE) throw e;
    }
  }

  private static void copy(File source, OutputStream output) throws IOException {
    long expected = source.length();
    long copied = 0;
    try (FileInputStream input = new FileInputStream(source)) {
      byte[] buffer = new byte[32768];
      int size;
      while ((size = input.read(buffer)) != -1) {
        output.write(buffer, 0, size);
        copied += size;
      }
    }
    if (copied == 0 || copied != expected) {
      throw new IOException("Temporary download changed or was incomplete while saving");
    }
    output.flush();
  }
}
