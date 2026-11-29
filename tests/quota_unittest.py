"""Pure quota policy cases; runnable without Home Assistant."""

import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    "quota", Path(__file__).parents[1] / "custom_components" / "openclash_ha_control" / "quota.py")
quota = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quota)
plans_spec = importlib.util.spec_from_file_location(
    "plans", Path(__file__).parents[1] / "custom_components" / "openclash_ha_control" / "plans.py")
plans = importlib.util.module_from_spec(plans_spec)
plans_spec.loader.exec_module(plans)


class QuotaTest(unittest.TestCase):
    def test_inline_nodes_require_explicit_current_config_provenance(self):
        proxies = {"Main": {"type": "Selector", "all": ["A"], "now": "A"},
                   "A": {"type": "Shadowsocks"}}
        collection = {"subscriptions": [{"id": "a", "name": "Config"}],
                      "config_sources": ["a"], "config_nodes": ["A"]}
        self.assertEqual(plans.attribution("Main", collection, proxies, {}), ("a", None))
        providers = {"default": {"proxies": [{"name": "A"}]},
                     "compatible": {"proxies": [{"name": "A"}]}}
        self.assertEqual(plans.attribution("Main", collection, proxies, providers), ("a", None))
        collection["config_error"] = "config_nodes_parse_failed"
        self.assertEqual(plans.attribution("Main", collection, proxies, providers)[1], "node_provider_ambiguous")
        collection.pop("config_error")
        collection["config_nodes"] = ["Other"]
        self.assertEqual(plans.attribution("Main", collection, proxies, providers)[1], "node_provider_ambiguous")
        self.assertEqual(plans.attribution("Main", collection, proxies, {})[1], "node_provider_not_found")
        collection["config_nodes"] = ["A"]
        collection["config_sources"] = ["a", "b"]
        self.assertEqual(plans.attribution("Main", collection, proxies, {})[1], "node_provider_not_found")

    def test_attribution_normalizes_names_and_uses_mapping_only_as_fallback(self):
        proxies = {"Main": {"type": "Selector", "all": ["A"], "now": "A"},
                   "A": {"type": "Shadowsocks"}}
        providers = {"Provider": {"proxies": [{"name": "A"}]}}
        collection = {"subscriptions": [{"id": "a", "name": " PROVIDER.yaml "}]}
        self.assertEqual(plans.attribution("Main", collection, proxies, providers), ("a", None))
        collection["subscriptions"][0]["name"] = "Different"
        self.assertEqual(plans.attribution("Main", collection, proxies, providers)[1], "provider_source_not_found")
        self.assertEqual(plans.attribution("Main", collection, proxies, providers,
                                          {"Provider": "a"}), ("a", None))
        self.assertEqual(plans.attribution("Main", collection, proxies, {})[1], "node_provider_not_found")
        providers["Other"] = providers["Provider"]
        self.assertEqual(plans.attribution("Main", collection, proxies, providers)[1], "node_provider_ambiguous")

    def test_main_group_inference_uses_mode_and_unique_root(self):
        proxies = {
            "GLOBAL": {"type": "Selector", "all": ["Main", "DIRECT"]},
            "Main": {"type": "Selector", "all": ["Region"]},
            "Region": {"type": "Selector", "all": ["Node"]},
        }
        self.assertEqual(plans.infer_main_group(proxies, "rule"), "Main")
        self.assertEqual(plans.infer_main_group(proxies, "global"), "GLOBAL")
        self.assertIsNone(plans.infer_main_group(proxies, "direct"))
        proxies["Other"] = {"type": "Selector", "all": ["Node"]}
        self.assertIsNone(plans.infer_main_group(proxies, "rule"))
        proxies.pop("Other")
        proxies["Region"]["all"] = ["Main"]
        self.assertIsNone(plans.infer_main_group(proxies, "rule"))

    def record(self, **values):
        return dict(id="stable", available=True, upload=5368709120,
                    download=10737418240, total=536870912000, **values)

    def test_exact_bytes_and_no_mutation(self):
        record = self.record()
        result = quota.calculate_quota(record)
        self.assertEqual(result["used"], 16106127360)
        self.assertEqual(result["remaining"], 520764784640)
        self.assertEqual(result["remaining_percent"], 97)
        self.assertIsNone(result["expire"])
        self.assertNotIn("used", record)

    def test_zero_and_explicit_unlimited(self):
        record = dict(upload=0, download=0, total=0, expire=0)
        self.assertEqual(quota.calculate_quota(record)["quota_type"], "unknown")
        result = quota.calculate_quota(record, True)
        self.assertEqual(result["quota_type"], "unlimited")
        self.assertIsNone(result["remaining"])
        self.assertIsNone(result["remaining_percent"])
        self.assertIsNone(result["expire"])

    def test_null_overflow_and_invalid_bytes(self):
        for value in (None, True, -1, 1.5, "1", quota.MAX_BYTES + 1):
            with self.assertRaises(ValueError):
                quota.calculate_quota(dict(upload=value, download=0, total=1))
        with self.assertRaises(ValueError):
            quota.calculate_quota(dict(upload=quota.MAX_BYTES, download=1, total=1))
        self.assertEqual(quota.calculate_quota(dict(upload=quota.MAX_BYTES, download=0,
                                                   total=quota.MAX_BYTES))["used"], quota.MAX_BYTES)

    def test_overdraw_and_selection(self):
        record = dict(id="a", available=True, upload=11, download=9, total=10)
        result = quota.select_quota(dict(subscriptions=[record]), "a")
        self.assertEqual((result["used"], result["remaining"], result["remaining_percent"]), (20, 0, 0))
        for records, identity in (([], ""), ([record], ""), ([record, dict(record, id="b")], ""), ([record], "missing")):
            with self.assertRaises(ValueError):
                quota.select_quota(dict(subscriptions=records), identity)
        self.assertEqual(quota.select_quota(dict(subscriptions=[record]), "a")["id"], "a")
        self.assertFalse(quota.select_quota(dict(subscriptions=[dict(id="a", available=False)]), "a")["available"])


if __name__ == "__main__":
    unittest.main()
