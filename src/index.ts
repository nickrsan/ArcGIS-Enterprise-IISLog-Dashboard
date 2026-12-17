import { startServer } from './server';

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Fatal error starting IIS ArcGIS Log Viewer:', err);
    process.exit(1);
  });
}
