import tseslint from "typescript-eslint";
export default tseslint.config(
  {
    ignores: [
      "**/.next/**",
      "**/.local/**",
      "**/dist/**",
      "**/next-env.d.ts",
      "**/node_modules/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@nexsuite/api",
            "@nexsuite/api/*",
            "@nexsuite/worker",
            "@nexsuite/server-domain*",
            "**/apps/api/**",
            "**/api/src/**",
            "**/worker/src/**",
            "@nestjs/*",
            "pg",
            "@prisma/*",
          ],
        },
      ],
    },
  },
);
