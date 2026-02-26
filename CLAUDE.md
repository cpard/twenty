# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Twenty is an open-source CRM built with modern technologies in a monorepo structure. The codebase is organized as an Nx workspace with multiple packages.

## Key Commands

### Development
```bash
# Start development environment (frontend + backend + worker)
yarn start

# Individual package development
npx nx start twenty-front     # Start frontend dev server
npx nx start twenty-server    # Start backend server
npx nx run twenty-server:worker  # Start background worker
```

### Testing
```bash
# Preferred: run a single test file (fast)
npx jest path/to/test.test.ts --config=packages/PROJECT/jest.config.mjs

# Run all tests for a package
npx nx test twenty-front      # Frontend unit tests
npx nx test twenty-server     # Backend unit tests
npx nx run twenty-server:test:integration:with-db-reset  # Integration tests with DB reset
# To run an indivual test or a pattern of tests, use the following command:
cd packages/{workspace} && npx jest "pattern or filename"

# Storybook
npx nx storybook:build twenty-front
npx nx storybook:test twenty-front

# When testing the UI end to end, click on "Continue with Email" and use the prefilled credentials.
```

### Code Quality
```bash
# Linting (diff with main - fastest, always prefer this)
npx nx lint:diff-with-main twenty-front
npx nx lint:diff-with-main twenty-server
npx nx lint:diff-with-main twenty-front --configuration=fix  # Auto-fix

# Linting (full project - slower, use only when needed)
npx nx lint twenty-front
npx nx lint twenty-server

# Type checking
npx nx typecheck twenty-front
npx nx typecheck twenty-server

# Format code
npx nx fmt twenty-front
npx nx fmt twenty-server
```

### Build
```bash
# Build packages (twenty-shared must be built first)
npx nx build twenty-shared
npx nx build twenty-front
npx nx build twenty-server
```

### Database Operations
```bash
# Database management
npx nx database:reset twenty-server         # Reset database
npx nx run twenty-server:database:init:prod # Initialize database
npx nx run twenty-server:database:migrate:prod # Run migrations

# Generate migration (replace [name] with kebab-case descriptive name)
npx nx run twenty-server:typeorm migration:generate src/database/typeorm/core/migrations/common/[name] -d src/database/typeorm/core/core.datasource.ts

# Sync metadata
npx nx run twenty-server:command workspace:sync-metadata
```

### GraphQL
```bash
# Generate GraphQL types (run after schema changes)
npx nx run twenty-front:graphql:generate
npx nx run twenty-front:graphql:generate --configuration=metadata
```

## Architecture Overview

### Tech Stack
- **Frontend**: React 18, TypeScript, Jotai (state), Emotion + Linaria (styling), Apollo Client (GraphQL), Vite + SWC
- **Backend**: NestJS 11, TypeORM + custom TwentyORM, PostgreSQL, Redis, GraphQL Yoga, BullMQ
- **Monorepo**: Nx 22 workspace managed with Yarn 4, Node 24+
- **i18n**: Lingui 5 with `.po` files and Crowdin
- **AI**: Vercel AI SDK supporting OpenAI, Anthropic, Google, and others

### Package Structure
```
packages/
├── twenty-front/          # React frontend SPA (port 3001)
├── twenty-server/         # NestJS backend API + worker (port 3000)
├── twenty-ui/             # Shared UI components library
├── twenty-shared/         # Common types and utilities
├── twenty-emails/         # Email templates with React Email
├── twenty-website/        # Next.js documentation website
├── twenty-zapier/         # Zapier integration
├── twenty-e2e-testing/    # Playwright E2E tests
├── twenty-sdk/            # Public TypeScript SDK
└── twenty-docker/         # Docker/Helm/K8s configs
```

**Nx module boundary tags** are enforced via ESLint: `scope:frontend` can only import `scope:shared`/`scope:frontend`, `scope:backend` can only import `scope:shared`/`scope:backend`.

### Core Architectural Concept: Workspace-Scoped Dynamic Schema

The most distinctive feature: every workspace gets its own dynamic database schema. Custom objects and fields defined in the UI become actual PostgreSQL tables/columns.

**Two-database pattern:**
1. **Core DB** (TypeORM, `core.datasource.ts`): Fixed schema for users, workspaces, feature flags, auth tokens
2. **Workspace DB** (TwentyORM): Per-workspace dynamic schema generated from `ObjectMetadata` + `FieldMetadata` entities

**TwentyORM** (`src/engine/twenty-orm/`): Custom ORM layer that generates TypeScript entity schemas dynamically from workspace metadata and provides workspace-scoped repositories. All workspace entities extend `BaseWorkspaceEntity`.

### Dual GraphQL Schemas
- `POST /graphql` — Per-workspace dynamic schema (CRM data: contacts, companies, deals, custom objects)
- `POST /metadata` — Fixed schema for managing the data model itself (CRUD on objects/fields)
- `REST /rest/*` — RESTful mirror of GraphQL workspace API
- `POST /mcp` — Model Context Protocol endpoint for AI agents

The workspace schema is dynamically built per-request by `WorkspaceSchemaBuilder` from ObjectMetadata.

### Authentication
Multiple Passport.js strategies: JWT (primary), Google OAuth, Microsoft OAuth, SAML, OIDC, SSO. Token types: AccessToken (short-lived), LoginToken (15 min), RefreshToken (90 days), TransientToken (OAuth handshakes), ApiKey (programmatic).

Guards in `src/engine/guards/`: `JwtAuthGuard`, `WorkspaceAuthGuard`, `UserAuthGuard`, `SettingsPermissionGuard`, etc. Role-based access via `PermissionsModule` with row-level permission predicates.

### Syncable Entity Pattern
For entities that sync across workspace migrations (views, roles, skills, agents, page layouts, command menu items):
1. TypeORM entity extending `SyncableEntity`
2. Flat entity type (denormalized, dates as strings)
3. Universal flat entity (foreign keys as universal identifiers)
4. Cache service with `@Cache` decorator (Redis-backed)
5. Transform utils (DTO → universal flat), Validator service (never throws, returns errors), Builder service (creates migration actions), Runner (executes against DB)

See `.cursor/skills/` for detailed implementation guides.

### Frontend Architecture
- **Routing**: React Router v6 with `useCreateAppRouter` for auth-aware routes
- **State**: Jotai atoms via custom wrappers (`createAtomState`, `createAtomSelector`, `createAtomFamilyState`); Apollo Client manages server cache separately
- **Styling**: Emotion for most components; Linaria (wyw-in-js) for performance-critical components (table cells, chips, avatars)
- **Key modules** in `src/modules/`: `object-record/` (core CRM views), `views/` (saved filter/sort configs), `settings/`, `auth/`, `workflow/`, `command-menu/`, `object-metadata/`

### Backend Module Organization
Top-level NestJS modules: `CoreEngineModule` (auth, workspace, user, messaging queues, file storage, email, billing, config, Redis, metrics, audit), `ModulesModule` (messaging sync, calendar sync, workflows, favorites), `CoreGraphQLApiModule`, `MetadataGraphQLApiModule`, `RestApiModule`, `McpModule`, `TwentyORMModule`.

### Key Development Principles
- **Functional components only** (no class components)
- **Named exports only** (no default exports)
- **Types over interfaces** (except when extending third-party interfaces)
- **String literals over enums** (except for GraphQL enums)
- **No 'any' type allowed** — strict TypeScript enforced
- **Event handlers preferred over useEffect** for state updates
- **No abbreviations** in variable names (`user` not `u`, `fieldMetadata` not `fm`)

### Naming Conventions
- **Variables/functions**: camelCase
- **Constants**: SCREAMING_SNAKE_CASE
- **Types/Classes**: PascalCase (suffix component props with `Props`, e.g. `ButtonProps`)
- **Files/directories**: kebab-case with descriptive suffixes (`.component.tsx`, `.service.ts`, `.entity.ts`, `.dto.ts`, `.module.ts`)
- **TypeScript generics**: descriptive names (`TData` not `T`)

### File Structure
- Components under 300 lines, services under 500 lines
- Import order: external libraries first, then internal (`@/` alias), then relative
- Use `@typescript-eslint/consistent-type-imports` (inline type imports enforced)

### Comments
- Use short-form comments (`//`), not JSDoc blocks
- Explain WHY (business logic), not WHAT
- Multi-line comments use multiple `//` lines, not `/** */`

### Database & Migrations
- Always generate migrations when changing `*.entity.ts` files
- Migration names must be kebab-case (e.g. `add-agent-turn-evaluation`)
- Include both `up()` and `down()` logic in migrations
- Never delete or rewrite committed migrations
- Migrations live in `src/database/typeorm/core/migrations/`

### Utility Helpers
Use existing helpers from `twenty-shared` instead of manual type guards:
- `isDefined()`, `isNonEmptyString()`, `isNonEmptyArray()`

## Development Workflow

IMPORTANT: Use Context7 for code generation, setup or configuration steps, or library/API documentation. Automatically use the Context7 MCP tools to resolve library IDs and get library docs without waiting for explicit requests.

### Before Making Changes
1. Always run linting (`lint:diff-with-main`) and type checking after code changes
2. Test changes with relevant test suites (prefer single-file test runs)
3. Ensure database migrations are generated for entity changes
4. Check that GraphQL schema changes are backward compatible
5. Run `graphql:generate` after any GraphQL schema changes

### Testing Strategy
- Test behavior, not implementation — focus on user perspective
- Query by user-visible elements (text, roles, labels) over test IDs
- Use `@testing-library/user-event` for realistic interactions
- Descriptive test names: "should [behavior] when [condition]"

## CI Environment (GitHub Actions)

When running in CI, the dev environment is **not** pre-configured. Dependencies are installed but builds, env files, and databases are not set up.

- **Before running tests, builds, lint, type checks, or DB operations**, run: `bash packages/twenty-utils/setup-dev-env.sh`
- **Skip the setup script** for tasks that only read code — architecture questions, code review, documentation, etc.
- The script is idempotent and safe to run multiple times.

## Key Configuration Files
- `nx.json` — Nx task definitions (build, test, lint, typecheck, fmt, storybook)
- `tsconfig.base.json` — Base TypeScript config (es2018, esnext module, decorators)
- `eslint.config.mjs` — ESLint v9 flat config with Nx boundary rules
- `packages/twenty-server/src/database/typeorm/core/core.datasource.ts` — TypeORM datasource
- `.cursor/rules/` — 14 rule files with detailed development guidelines
- `.cursor/skills/` — Implementation guides (syncable entity pattern)
