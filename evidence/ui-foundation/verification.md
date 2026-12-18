# Common Admin UI foundation

The existing 01B authentication contract drives the Login, Account Security and authenticated view at /login. The verified realm chooses the platform or company layout. The shell exposes Overview and Account Security only, with local page search and a profile menu. Notifications and SRS business navigation are deferred until their scoped functionality exists. Overview shows live session context and provides reusable components for headings, breadcrumbs, navigation, buttons, fields, tables, filtering, pagination, feedback and dialogs. No operational figures or sample transactions were added.

The screenshot reference informed the compact grouped navigation, white surfaces and restrained blue accent. Implementation uses the existing Next.js route structure and CSS, without a new dependency or copied assets.

## Local verification

- Format, ESLint, web typecheck, workspace build and final web rebuild passed.
- The first browser run reached the platform overview but failed an uppercase role assertion. The updated assertion checks the displayed role without depending on capitalization.
- Final test:01b with Edge passed. The disposable fixture used fresh Super Admin, Company Admin and Company User accounts. Verified login, TOTP, the appropriate realm, desktop collapse, page search, navigation to Account Security and back, tablet width, mobile drawer, Escape dismissal and sign-out. The related authentication and PostgreSQL regression groups passed.
- Screenshots in ignored .local/01b-browser include login-super_admin.png, account-security.png, session-super_admin.png, session-admin.png, tablet-admin.png and mobile-admin.png. Capture occurs before entering credentials or after clearing them.

Restart the private review fixture with corepack.cmd pnpm review:01b and open http://127.0.0.1:3110/login. The launcher prints fresh test account details in the interactive terminal. Existing user-owned fixture processes were left untouched. Product Owner visual approval remains pending.
