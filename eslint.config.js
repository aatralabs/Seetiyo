import js from '@eslint/js'

export default [
  js.configs.recommended,
  {
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2025, // import attributes (with { type: 'json' })
      globals: {
        ...js.configs.recommended.globals,
        process: 'readonly',
        __dirname: 'readonly',
        require: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        Response: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
      },
    },
    rules: {
      'no-console': 'off',
      'no-unused-vars': 'warn',
      'no-restricted-syntax': ['error', 'LabeledStatement', 'WithStatement'],
    },
  },
  {
    // The setup page's script runs in the browser, as a plain script
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        window: 'readonly', document: 'readonly', navigator: 'readonly', CSS: 'readonly',
        requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', btoa: 'readonly', TextEncoder: 'readonly',
      },
    },
  },
  {
    // Tests replace fetch and build requests and answers by hand
    files: ['tests/**'],
    languageOptions: {
      globals: { global: 'writable', Request: 'readonly', Response: 'readonly', Headers: 'readonly' },
    },
  },
]
