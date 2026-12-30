/**
 * Minimal EBML reader for the WebM files that webm.js writes. It imports nothing, because the Node
 * tests and the browser check both load it.
 */

function descriptorLength(firstByte) {
    let len = 1;
    for (let mask = 0x80; mask > 0; mask >>= 1) {
        if (firstByte & mask) break;
        len++;
    }
    return len;
}

function readId(buf, offset) {
    const len = descriptorLength(buf[offset]);
    let id = '';
    for (let i = 0; i < len; i++) id += buf[offset + i].toString(16).padStart(2, '0');
    return { id, len };
}

function readSize(buf, offset) {
    const len = descriptorLength(buf[offset]);
    let value = buf[offset] & (0xff >> len);
    for (let i = 1; i < len; i++) value = value * 256 + buf[offset + i];
    return { value, len };
}

/** Yields the direct children of a byte range. */
function* children(buf, start, end) {
    let offset = start;
    while (offset < end) {
        const { id, len: idLen } = readId(buf, offset);
        const { value: size, len: sizeLen } = readSize(buf, offset + idLen);
        const dataStart = offset + idLen + sizeLen;
        yield { id, size, data: buf.subarray(dataStart, dataStart + size) };
        offset = dataStart + size;
    }
}

export const childrenOf = (data) => [...children(data, 0, data.length)];
export const find = (data, id) => childrenOf(data).find(c => c.id === id);
export const findAll = (data, id) => childrenOf(data).filter(c => c.id === id);
export const readUint = (data) => data.reduce((acc, b) => acc * 256 + b, 0);
export const readStr = (data) => new TextDecoder().decode(data);

/** The number of SimpleBlock elements in all clusters of the segment. */
export function countSimpleBlocks(bytes) {
    const segment = find(bytes, '18538067');
    return findAll(segment.data, '1f43b675')
        .reduce((total, cluster) => total + findAll(cluster.data, 'a3').length, 0);
}
