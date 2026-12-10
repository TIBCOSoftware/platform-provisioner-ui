/*
 * Copyright © 2025. Cloud Software Group, Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import js from '@eslint/js';
import globals from 'globals';
import vue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';
import typescript from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import prettier from 'eslint-config-prettier';
import playwright from 'eslint-plugin-playwright';

export default [
  {
    // Build output, reports and caches are never linted.
    ignores: ['dist/**', 'coverage/**', 'playwright-report/**', 'test-results/**'],
  },
  {
    // Formatting is Prettier's job: turn off every rule that conflicts with it.
    // This must come BEFORE the blocks below, otherwise it would also switch off
    // the rules they enable on purpose (`curly`, `semi`, `object-curly-spacing`).
    rules: {
      ...prettier.rules,
    },
  },
  {
    files: ['server/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        __dirname: 'readonly',
        module: 'readonly',
      },
    },
    rules: {
      // Incorporating the recommended ESLint rules
      // ...js.configs.recommended.rules,
      'no-console': 'off',
    },
  },
  {
    files: ['src/**/*.{vue,js,jsx,cjs,mjs}'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        // `<script lang="ts">` blocks are parsed by the TypeScript parser.
        parser: tsParser,
      },
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        // Injected at build time by `define` in vite.config.ts.
        __APP_VERSION__: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        exports: 'readonly',
        module: 'readonly',
        require: 'readonly',
        process: 'readonly',
        console: 'readonly',
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        Buffer: "readonly",
        TextDecoder: 'readonly',
        fetch: 'readonly',
        AbortController: 'readonly',
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: true,
    },
    plugins: {
      vue: vue,
      '@typescript-eslint': typescript,
    },
    rules: {
      // Incorporating the recommended rules from 'plugin:vue/essential' (Vue 3)
      ...vue.configs['essential'].rules,
      // Incorporating the recommended ESLint rules
      ...js.configs.recommended.rules,
      ...typescript.configs['recommended'].rules,

      // TypeScript configuration from @vue/eslint-config-typescript
      '@typescript-eslint/no-unused-vars': ['error'],

      // Disallow console.log statements in production
      'no-console': process.env.NODE_ENV === 'production' ? 'warn' : 'off',
      'no-debugger': process.env.NODE_ENV === 'production' ? 'warn' : 'off',

      // Enforce semicolons at the end of statements
      "semi": ["error", "always"],

      // Indentation is left to Prettier: the core `indent` rule conflicts with it.

      // Disallow unused variables. The base rule misreads TypeScript signatures
      // (e.g. parameter names in `defineEmits<{ (e: 'x', v: string): void }>()`),
      // so the TypeScript-aware rule above does the job instead.
      "no-unused-vars": "off",

      // Enforce strict equality (===) and inequality (!==)
      "eqeqeq": ["error", "always"],

      // Disallow the use of undeclared variables
      "no-undef": ["error"],
      //
      // // Enforce curly braces for all control statements
      "curly": ["error", "all"],

      // Enforce consistent return values in functions
      "consistent-return": ["error"],

      // Enforce consistent spacing inside braces of object literals
      "object-curly-spacing": ["error", "always"],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: {
      '@typescript-eslint': typescript,
    },
    rules: {
      ...typescript.configs['recommended'].rules,
      '@typescript-eslint/no-unused-vars': ['error'],
    },
  },
  {
    files: ['e2e/**/*.{test,spec}.{js,ts,jsx,tsx}'],
    languageOptions: {
      parser: tsParser,
    },
    plugins: {
      playwright: playwright,
    },
    rules: {
      ...playwright.configs.recommended.rules,
    },
  },
  {
    ignores: ['**/*.d.ts']
  },
];
