import importlib.util
import os
import unittest
from pathlib import Path


# El módulo lee DATABASE_URL al importarse; estas pruebas no abren conexiones.
os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost/test")

MODULE_PATH = Path(__file__).with_name("cloudflared-health.py")
spec = importlib.util.spec_from_file_location("cloudflared_health", MODULE_PATH)
cloudflared_health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloudflared_health)


class DetermineStatusTests(unittest.TestCase):
    def test_current_cloudflared_ha_connections_mark_tunnel_healthy(self):
        metrics = {"cloudflared_tunnel_ha_connections": [{"value": 4.0}]}

        self.assertEqual(cloudflared_health.determine_status(metrics), "healthy")

    def test_legacy_active_streams_remain_supported(self):
        metrics = {"cloudflared_tunnel_active_streams": [{"value": 1.0}]}

        self.assertEqual(cloudflared_health.determine_status(metrics), "healthy")

    def test_no_connection_metric_is_down(self):
        self.assertEqual(cloudflared_health.determine_status({}), "down")


if __name__ == "__main__":
    unittest.main()
