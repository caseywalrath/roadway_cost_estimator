import csv
import json
from pathlib import Path
import tempfile
import unittest

from scripts.build_bidder_price_partitions import build_partitions


class BidderPricePartitionsTest(unittest.TestCase):
    def make_root(self, root: Path) -> tuple[Path, list[dict[str, str]]]:
        state = root / "states" / "test"
        state.mkdir(parents=True)
        files = {"bidItemPrices": "states/test/prices.csv", "bidItemPricesByContract": "states/test/bid_item_prices_by_contract/index.json"}
        (root / "manifest.json").write_text(json.dumps({"states": [{"code": "TEST", "files": files}]}))
        rows = [
            {"contract_id": "../unsafe/name", "item_code": "0012", "unit_price": "12.5000", "locator": 'a,"quoted"\nline'},
            {"contract_id": "other", "item_code": "0000", "unit_price": "0", "locator": "x"},
            {"contract_id": "../unsafe/name", "item_code": "0013", "unit_price": "-2.00", "locator": "y"},
        ]
        with (state / "prices.csv").open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
        return state, rows

    def test_preserves_rows_fields_and_deterministic_safe_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            state, rows = self.make_root(root)
            self.assertEqual(build_partitions(root), {"TEST": 3})
            index_path = state / "bid_item_prices_by_contract" / "index.json"
            first_index = index_path.read_bytes()
            index = json.loads(first_index)
            first_files = {}
            for contract_id, path in index["contracts"].items():
                shard = root / path
                self.assertEqual(shard.parent, index_path.parent)
                self.assertRegex(shard.name, r"^[0-9a-f]{64}\.csv$")
                with shard.open(newline="", encoding="utf-8") as stream:
                    self.assertEqual(list(csv.DictReader(stream)), [row for row in rows if row["contract_id"] == contract_id])
                first_files[path] = shard.read_bytes()
            build_partitions(root)
            self.assertEqual(index_path.read_bytes(), first_index)
            self.assertEqual({path: (root / path).read_bytes() for path in first_files}, first_files)

    def test_handles_more_than_open_file_limit_and_removes_obsolete_shards(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            state, _ = self.make_root(root)
            source = state / "prices.csv"
            with source.open("w", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=["contract_id", "value"])
                writer.writeheader()
                writer.writerows({"contract_id": str(i), "value": str(j)} for j in range(2) for i in range(70))
            self.assertEqual(build_partitions(root), {"TEST": 140})
            index_path = state / "bid_item_prices_by_contract" / "index.json"
            index = json.loads(index_path.read_text())
            with (root / index["contracts"]["0"]).open(newline="") as stream:
                self.assertEqual([row["value"] for row in csv.DictReader(stream)], ["0", "1"])
            source.write_text("contract_id,value\n0,last\n")
            self.assertEqual(build_partitions(root), {"TEST": 1})
            self.assertEqual(len(list(index_path.parent.glob("*.csv"))), 1)

    def test_rejects_empty_contract_and_escaping_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            state, _ = self.make_root(root)
            (state / "prices.csv").write_text("contract_id,value\n,1\n")
            with self.assertRaisesRegex(ValueError, "Empty contract_id"):
                build_partitions(root)
            manifest = json.loads((root / "manifest.json").read_text())
            manifest["states"][0]["files"]["bidItemPricesByContract"] = "../outside/index.json"
            (root / "manifest.json").write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "inside the data root"):
                build_partitions(root)

    def test_rejects_malformed_column_counts(self):
        for body in ["contract_id,value\na,1,extra\n", "contract_id,value\na\n"]:
            with self.subTest(body=body), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                state, _ = self.make_root(root)
                (state / "prices.csv").write_text(body)
                with self.assertRaisesRegex(ValueError, "Malformed bidder row"):
                    build_partitions(root)


if __name__ == "__main__":
    unittest.main()
