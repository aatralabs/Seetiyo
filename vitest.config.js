import { defineConfig } from 'vitest/config'
import { TEST_DATABASE_URL } from './tests/setup/test-db.mjs'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    fileParallelism: false,
    include: ['tests/**/*.{js,mjs}'],
    exclude: [
      'node_modules',
      '.git',
      'src/db/schema.js',
      'tests/setup/**',
    ],
    // Tests run against an isolated database (default: seetiyo_test), never DATABASE_URL
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      // All app.request() calls share one client address; tests that cover limits enable them
      RATE_LIMIT_DISABLED: 'true',
      // Advertise every row even though test databases start with no catalog results;
      // tests that cover hiding enable it
      HIDE_EMPTY_CATALOGS: 'false',
      // No test reads the list of Tamil dubs from GitHub; its own tests hand one in
      DUB_LIST: 'off',
      // Nor asks which titles have Tamil audio on a streaming service
      STREAMING_AVAILABILITY_KEY: '',
      // Fixtures rarely set posters; the poster rule has its own test
      ROW_REQUIRE_POSTER: 'false',
      // Dub runs never read the real Wikipedia; the Wikipedia check's tests pass fakes
      DUB_WIKIPEDIA: 'off',
      // Opening a title new to the database doesn't start a background dub check in tests
      DUB_ON_OPEN: 'off',
      // No pause between Wikipedia reads made for people opening titles
      WIKIPEDIA_OPEN_GAP_MS: '0',
    },
    // Vitest's on-disk cache of transformed files went stale after edits on Windows ("failed
    // to find the runner" in every file until a rerun); the suite's time is the database's
    fsModuleCache: false,
    globalSetup: ['./tests/setup/global-setup.mjs'],
    setupFiles: ['./tests/setup/guard.mjs'],
    // npm run test:coverage: how much of the app the tests run (report in coverage/)
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['src/generated/**'],
      reporter: ['text-summary', 'html'],
    },
  },
})
