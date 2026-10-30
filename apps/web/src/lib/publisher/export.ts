'use client';

export interface OutFile {
  path: string; // e.g. "catalog/default.json" or "audio/<sha>.m4a"
  data: Uint8Array | string;
}

type DirHandle = FileSystemDirectoryHandle;
type PickerWindow = Window & {
  showDirectoryPicker?: (o?: { mode?: 'readwrite' }) => Promise<DirHandle>;
};

export const canPickFolder = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** Ask for a folder (e.g. your site's `apps/web/public`) and write every file into it, creating sub-folders. */
export async function writeToFolder(files: OutFile[]): Promise<{ folder: string }> {
  const root = await (window as PickerWindow).showDirectoryPicker?.({ mode: 'readwrite' });
  if (!root) throw new Error('Folder access is not available in this browser.');
  for (const f of files) {
    const parts = f.path.split('/');
    const name = parts.pop() as string;
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await (
      handle as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }
    ).createWritable();
    try {
      await w.write(
        (typeof f.data === 'string'
          ? new TextEncoder().encode(f.data)
          : f.data) as unknown as BufferSource,
      );
    } finally {
      await w.close();
    }
  }
  return { folder: root.name };
}

/** Fallback for browsers without folder access: one download per file (the path's slashes become dashes). */
export function downloadFiles(files: OutFile[]): void {
  for (const f of files) {
    const url = URL.createObjectURL(new Blob([f.data as unknown as BlobPart]));
    const a = document.createElement('a');
    a.href = url;
    a.download = f.path.replace(/\//g, '--');
    a.click();
    URL.revokeObjectURL(url);
  }
}
