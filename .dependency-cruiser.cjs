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
      comment: "Browser frontend modules must not import Cloudflare Worker application modules (except the shared read-only bilingual status copy table).",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "^web/strategy-switch-console/(?:worker\\.js|application/)",
        pathNot: "^web/strategy-switch-console/application/runtime_instances/account_management_text\\.js$",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      path: "(?:node_modules|/dist/|v2_asset_map\\.js$|\\.d\\.ts$)",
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
