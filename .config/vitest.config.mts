import { defineConfig } from 'vitest/config'

const mid = 'test/unit/**/*.mid.test.mts'
const slow = 'test/unit/**/*.slow.test.mts'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'fast',
          include: ['test/unit/**/*.test.mts'],
          exclude: [mid, slow],
        },
      },
      { test: { name: 'mid', include: [mid] } },
      { test: { name: 'slow', include: [slow] } },
    ],
  },
})
