const path = require("node:path");

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Prevent circular dependencies across console worker and frontend modules.",
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: "application-no-worker-entrypoint",
      severity: "error",
      comment: "Application modules must not import top-level worker.js entrypoint.",
      from: {
        path: "^web/strategy-switch-console/application/",
      },
      to: {
        path: "^web/strategy-switch-console/worker\\.js$",
      },
    },
    {
      name: "frontend-no-worker-server",
      severity: "error",
      comment: "Browser frontend modules must not import Cloudflare Worker application modules (except the shared read-only bilingual status copy table in docs/account-mapping-authority.md). frontend/scripts/ is build-time Node tooling.",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "^web/strategy-switch-console/(?:worker\\.js|application/)",
        pathNot: "^web/strategy-switch-console/application/runtime_instances/account_management_text\\.js$",
      },
    },
    {
      name: "frontend-no-worker-server-transitive",
      severity: "error",
      comment: "Browser frontend modules must not reach Cloudflare Worker or server application modules transitively; only the seven explicit pure shared helpers are allowlisted.",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "^web/strategy-switch-console/(?:worker\\.js|application/)",
        pathNot: "^web/strategy-switch-console/application/(?:runtime_instances/account_management_text|account_mapping/management_cohort|account_mapping/policy|market_sessions/data|market_sessions/xnys_calendar|sizing_unit/freshness|sizing_unit/nav)\\.js$",
        reachable: true,
      },
    },
    {
      name: "shared-copy-table-leaf-only",
      severity: "error",
      comment: "Keep shared account_management_text.js dependency-free so the frontend exemption cannot pull server code transitively.",
      from: {
        path: "^web/strategy-switch-console/application/runtime_instances/account_management_text\\.js$",
      },
      to: {
        path: ".+",
      },
    },
    {
      name: "frontend-no-node-scripts",
      severity: "error",
      comment: "Browser frontend source must not import Node-only scripts (frontend/scripts/ or any .mjs/.cjs tooling outside frontend/src/).",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "(?:^web/strategy-switch-console/frontend/scripts/|\\.(?:mjs|cjs)$)",
        pathNot: "^web/strategy-switch-console/frontend/src/",
      },
    },
    {
      name: "frontend-no-node-scripts-transitive",
      severity: "error",
      comment: "Browser frontend source must not reach Node-only scripts transitively through shared JS helpers.",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "(?:^web/strategy-switch-console/frontend/scripts/|\\.(?:mjs|cjs)$)",
        pathNot: "^web/strategy-switch-console/frontend/src/",
        reachable: true,
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      // Generated bundle asset map, Vite dist output, and ambient TypeScript declaration files.
      path: "(?:node_modules|/dist/|^web/strategy-switch-console/v2_asset_map\\.js$|\\.d\\.ts$)",
    },
    tsConfig: {
      fileName: path.join(__dirname, "web/strategy-switch-console/frontend/tsconfig.json"),
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
