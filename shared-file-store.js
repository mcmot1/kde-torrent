const fs = require('fs');
const path = require('path');

function fileSignature(file) {
  try {
    const stat = fs.statSync(file.path);
    return [file.path, stat.size, stat.mtimeMs, stat.ctimeMs];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [file.path, null];
  }
}

// Keep the chunk store's existing file layout and piece mapping. Open files
// read-only for reads and release write handles after each write on Windows.
function sharedFileStore(BaseStore) {
  return class SharedFileStore extends BaseStore {
    constructor(length, options) {
      super(length, options);
      this.pendingWrites = 0;
      this.checkedPieces = new Set();
      this.torrent = options.torrent;
      if (this.torrent) this.torrent.resumeStore = this;
      try { this.signatures = this.snapshot(); }
      catch { this.signatures = null; }
      for (const [index, file] of this.files.entries()) {
        let pending = 0;
        let closing = false;
        let finishClose;
        let writeQueue = Promise.resolve();
        const perform = (operation, callback) => {
          if (closing) return queueMicrotask(() => callback(new Error('Storage is closed')));
          pending++;
          operation().then(
            (data) => callback(null, data),
            (error) => callback(error)
          ).finally(() => {
            pending--;
            if (!pending && finishClose) finishClose();
          });
        };
        const handle = {
          read: (offset, size, cb) => perform(async () => {
            const fd = await fs.promises.open(file.path, 'r');
            try {
              const data = Buffer.allocUnsafe(size);
              let read = 0;
              while (read < size) {
                const result = await fd.read(data, read, size - read, offset + read);
                if (!result.bytesRead) throw new Error('Unexpected end of file');
                read += result.bytesRead;
              }
              return data;
            } finally { await fd.close(); }
          }, cb),
          write: (offset, data, cb) => perform(() => {
            const write = writeQueue.then(async () => {
              if (this.signatures) {
                try {
                  if (JSON.stringify(fileSignature(file)) !== JSON.stringify(this.signatures[index])) this.signatures = null;
                } catch { this.signatures = null; }
              }
              await fs.promises.mkdir(path.dirname(file.path), { recursive: true });
              let fd;
              try { fd = await fs.promises.open(file.path, 'r+'); }
              catch (error) {
                if (error.code !== 'ENOENT') throw error;
                try { fd = await fs.promises.open(file.path, 'wx+'); }
                catch (createError) {
                  if (createError.code !== 'EEXIST') throw createError;
                  fd = await fs.promises.open(file.path, 'r+');
                }
              }
              try {
                let written = 0;
                while (written < data.length) {
                  const result = await fd.write(data, written, data.length - written, offset + written);
                  if (!result.bytesWritten) throw new Error('Unable to write file');
                  written += result.bytesWritten;
                }
              } finally { await fd.close(); }
              if (this.signatures) {
                try { this.signatures[index] = fileSignature(file); }
                catch { this.signatures = null; }
              }
            });
            writeQueue = write.catch(() => {});
            return write;
          }, cb),
          close: (cb) => {
            closing = true;
            if (pending) finishClose = cb;
            else queueMicrotask(() => cb(null));
          },
        };
        file.open = (cb) => cb(null, handle);
      }
    }

    put(index, data, cb) {
      this.pendingWrites++;
      super.put(index, data, (error) => {
        this.pendingWrites--;
        cb(error);
      });
    }

    get(index, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = null; }
      super.get(index, opts, (error, data) => {
        if (this.torrent && !this.torrent.ready) this.checkedPieces.add(index);
        cb(error, data);
      });
    }

    snapshot() {
      return this.files.map(fileSignature);
    }

    checkpoint() {
      if (!this.signatures || JSON.stringify(this.snapshot()) !== JSON.stringify(this.signatures)) {
        this.signatures = null;
      }
      return this.signatures;
    }
  };
}

module.exports = sharedFileStore;
