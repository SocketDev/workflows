import { pipeline } from 'node:stream/promises'
import { constants, createZstdCompress } from 'node:zlib'

const compressor = createZstdCompress({
  params: {
    [constants.ZSTD_c_compressionLevel]: 9,
    [constants.ZSTD_c_checksumFlag]: 1,
  },
})
await pipeline(process.stdin, compressor, process.stdout)
