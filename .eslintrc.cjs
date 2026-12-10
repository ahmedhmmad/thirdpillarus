module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: { node: true, es2022: true },
  ignorePatterns: ['node_modules/', 'dist/', 'docs/', '.superpowers/'],
  overrides: [
    {
      // eslint-plugin-css-logical does not exist on npm. Enforce logical (RTL-safe)
      // properties in apps/web inline styles via no-restricted-syntax; CSS files are
      // covered by stylelint-use-logical (.stylelintrc.json).
      files: ['apps/web/**/*.{ts,tsx}'],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector:
              "Property[key.name=/^(margin|padding)(Left|Right)$|^(left|right)$|^border(Left|Right)(Width|Style|Color)?$/]",
            message: 'Use logical properties (marginInlineStart, insetInlineEnd, ...) for RTL support.',
          },
          {
            // Quoted keys (Literal), camelCase or kebab-case: { 'margin-left': 1 }
            selector:
              "Property[key.value=/^(margin|padding)(Left|Right|-left|-right)$|^(left|right)$|^border(Left|Right|-left|-right)((-?(Width|Style|Color))|-width|-style|-color)?$/]",
            message: 'Use logical properties (marginInlineStart, insetInlineEnd, ...) for RTL support.',
          },
        ],
      },
    },
  ],
};
