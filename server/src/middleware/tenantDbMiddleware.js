import { getTenantConnection, TenantConnectionError } from "../config/tenantConnectionManager.js";

/**
 * Middleware that binds a dedicated/isolated Mongoose connection and models
 * to the request based strictly on the verified req.tenantId.
 * Never accepts tenant ID or connection strings from user/client inputs.
 */
export async function tenantDbMiddleware(req, res, next) {
  const tenantId = req.tenantId || req.user?.tenantId;
  if (!tenantId) {
    return res.status(401).json({
      message: "Authentication required to access workspace database.",
    });
  }

  try {
    const lease = await getTenantConnection(tenantId, req.tenant);
    const { connection, models, mode, dbName } = lease;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      lease.release();
    };

    res.once("finish", release);
    res.once("close", release);
    req.tenantConnection = connection;
    req.models = models;
    req.tenantDbMode = mode;
    req.tenantDbName = dbName;
    return next();
  } catch (error) {
    if (error instanceof TenantConnectionError) {
      const details = error.details || {};
      const mongoCode = details.originalErrorCode;
      const mongoName = details.originalErrorName || "unknown";
      const mongoCodeName = details.originalErrorCodeName || null;
      console.error(`[TenantDbMiddleware:${req.requestId || "no-request-id"}] Workspace database connection failed`, {
        mongoCode: mongoCode || null,
        mongoName,
        mongoCodeName,
        targetMode: details.mode || null,
        targetDatabase: details.dbName || null,
      });

      if (/database name.*too long|max database name length/i.test(details.originalError || "")) {
        return res.status(503).json({
          code: "TENANT_DB_NAME",
          message: "The generated workspace database name exceeds this MongoDB cluster's limit. Update the backend and retry.",
        });
      }
      if (mongoCode === 13 || /not authorized|unauthorized/i.test(details.originalError || "")) {
        return res.status(503).json({
          code: "TENANT_DB_PERMISSION",
          message: "The MongoDB user cannot read and write this workspace database. Update its Atlas Database Access permissions for tenant databases, then retry.",
        });
      }
      if (mongoCode === 18 || /authentication failed|bad auth/i.test(details.originalError || "")) {
        return res.status(503).json({
          code: "TENANT_DB_AUTH",
          message: "MongoDB rejected the backend credentials. Check the Render MONGO_URI and Atlas database user, then retry.",
        });
      }
      if (/does not support retryable writes|replica set|transaction numbers are only allowed/i.test(details.originalError || "")) {
        return res.status(503).json({
          code: "TENANT_DB_TOPOLOGY",
          message: "This workspace database needs a MongoDB replica set for LedgerGuard's transactional billing features. Connect the backend to MongoDB Atlas or another replica-set deployment.",
        });
      }
      if (/ServerSelection|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(`${mongoName} ${details.originalError || ""}`)) {
        return res.status(503).json({
          code: "TENANT_DB_NETWORK",
          message: "The backend could not reach the workspace database. Check the Atlas cluster status and Network Access settings.",
        });
      }
      return res.status(503).json({
        code: "TENANT_DB_UNAVAILABLE",
        message: "Unable to connect to your workspace database. Please try again shortly.",
      });
    }
    return next(error);
  }
}
