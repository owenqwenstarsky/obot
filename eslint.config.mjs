import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated bundle (scripts/build-artifact-runtime.mjs).
    "public/artifact-runtime/**",
    // Vendored CLIProxyAPI fork (Go); has its own tooling.
    "cliproxy/**",
  ]),
]);

export default eslintConfig;
