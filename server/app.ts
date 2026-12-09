import { Hono } from 'hono';
import { attachDbMiddleware, type AppBindings, type AppVariables } from './edgeContext.ts';
import { kioskRoutes } from './routes/kiosk.ts';
import { adminCoreRoutes, authRoutes } from './routes/adminCore.ts';
import { adminConfigRoutes } from './routes/adminConfig.ts';
import { adminPayrollRoutes } from './routes/adminPayroll.ts';

export const app = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

app.use('/api/*', attachDbMiddleware);

app.route('/api/kiosk', kioskRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/admin/payroll', adminPayrollRoutes);
app.route('/api/admin', adminCoreRoutes);
app.route('/api/admin', adminConfigRoutes);

app.onError((err, c) => {
  console.error('[HRIS Worker Error]', err);
  return c.json({ error: 'Internal server error.' }, 500);
});
