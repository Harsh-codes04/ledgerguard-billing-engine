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
      console.error(`[TenantDbMiddleware] Database routing failed for tenant ${tenantId}:`, error.message);
      return res.status(503).json({
        message: "Unable to connect to your workspace database. Please try again shortly.",
      });
    }
    return next(error);
  }
}
