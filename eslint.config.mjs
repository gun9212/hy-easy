import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "**/.next/**", "demos/**", "output/**", "next-env.d.ts"]),
  {
    // src/lib/zod.ts turns on jitless before any schema parses; a direct import can trip the CSP.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/zod.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "zod", message: 'Import z from "@/lib/zod" instead.' }],
          patterns: [{ group: ["zod/*"], message: 'Import z from "@/lib/zod" instead.' }],
        },
      ],
    },
  },
]);
