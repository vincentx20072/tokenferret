import fs from 'node:fs';
/**
 * Fast JSONL line reader. Node's readline is slow on multi-megabyte lines (Claude Code logs
 * contain lines up to several MB), so we split 1 MiB chunks on '\n' directly.
 * Supports starting at a byte offset for incremental parsing; `onEnd` receives the byte offset
 * just past the last complete line (a trailing partial line is not consumed).
 */
export async function* readLines(file, startOffset = 0, onEnd) {
    const fh = await fs.promises.open(file, 'r');
    const chunk = Buffer.allocUnsafe(1 << 20);
    let carry = [];
    let carryLen = 0;
    let pos = startOffset;
    let consumed = startOffset;
    try {
        for (;;) {
            const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
            if (bytesRead === 0)
                break;
            pos += bytesRead;
            const view = chunk.subarray(0, bytesRead);
            let start = 0;
            let idx;
            while ((idx = view.indexOf(10, start)) !== -1) {
                let lineBuf = view.subarray(start, idx);
                if (carryLen) {
                    carry.push(lineBuf);
                    lineBuf = Buffer.concat(carry, carryLen + lineBuf.length);
                    carry = [];
                    carryLen = 0;
                }
                consumed += lineBuf.length + 1;
                let end = lineBuf.length;
                if (end > 0 && lineBuf[end - 1] === 13)
                    end--;
                if (end > 0)
                    yield lineBuf.toString('utf8', 0, end);
                start = idx + 1;
            }
            if (start < bytesRead) {
                const rest = Buffer.from(view.subarray(start));
                carry.push(rest);
                carryLen += rest.length;
            }
        }
        // A final line without a trailing newline is complete only if it parses; let the caller decide.
        if (carryLen) {
            const tail = Buffer.concat(carry, carryLen).toString('utf8').replace(/\r$/, '');
            if (tail.trim()) {
                try {
                    JSON.parse(tail);
                    consumed += carryLen;
                    yield tail;
                }
                catch {
                    /* incomplete line still being written: leave it for the next incremental read */
                }
            }
        }
    }
    finally {
        await fh.close();
        onEnd?.(consumed);
    }
}
