"""Build ignored, reproducible contract CSVs from canonical bidder-price tables."""
from __future__ import annotations

import argparse
from collections import OrderedDict
import csv
import hashlib
import json
from pathlib import Path
import re
from typing import TextIO


def build_partitions(data_root: Path) -> dict[str, int]:
    data_root = data_root.resolve()
    manifest = json.loads((data_root / "manifest.json").read_text(encoding="utf-8"))
    totals: dict[str, int] = {}
    for state in manifest["states"]:
        files = state["files"]
        if not files.get("bidItemPricesByContract"):
            continue
        source = (data_root / files["bidItemPrices"]).resolve()
        index_path = (data_root / files["bidItemPricesByContract"]).resolve()
        if not source.is_relative_to(data_root) or not index_path.is_relative_to(data_root):
            raise ValueError("Bidder-price paths must remain inside the data root.")
        output_dir = index_path.parent
        output_dir.mkdir(parents=True, exist_ok=True)
        contracts: dict[str, str] = {}
        handles: OrderedDict[str, tuple[TextIO, csv.DictWriter]] = OrderedDict()
        count = 0
        try:
            with source.open(encoding="utf-8-sig", newline="") as stream:
                reader = csv.DictReader(stream)
                if not reader.fieldnames or "contract_id" not in reader.fieldnames:
                    raise ValueError(f"Missing contract_id column: {source}")
                for row in reader:
                    contract_id = row["contract_id"]
                    if not contract_id:
                        raise ValueError(f"Empty contract_id in {source}, row {reader.line_num}")
                    if None in row or any(value is None for value in row.values()):
                        raise ValueError(f"Malformed bidder row in {source}, row {reader.line_num}")
                    filename = hashlib.sha256(contract_id.encode("utf-8")).hexdigest() + ".csv"
                    first_row = contract_id not in contracts
                    contracts[contract_id] = (output_dir / filename).relative_to(data_root).as_posix()
                    if filename in handles:
                        handle, writer = handles.pop(filename)
                    else:
                        if len(handles) >= 64:
                            _, (old_handle, _) = handles.popitem(last=False)
                            old_handle.close()
                        handle = (output_dir / (filename + ".tmp")).open(
                            "w" if first_row else "a", encoding="utf-8", newline=""
                        )
                        writer = csv.DictWriter(handle, fieldnames=reader.fieldnames)
                        if first_row:
                            writer.writeheader()
                    handles[filename] = (handle, writer)
                    writer.writerow(row)
                    count += 1
        finally:
            for handle, _ in handles.values():
                handle.close()

        expected = {Path(path).name for path in contracts.values()}
        for filename in sorted(expected):
            (output_dir / (filename + ".tmp")).replace(output_dir / filename)
        index_body = json.dumps({"schemaVersion": 1, "contracts": dict(sorted(contracts.items()))}, indent=2) + "\n"
        index_temporary = index_path.with_suffix(".json.tmp")
        index_temporary.write_text(index_body, encoding="utf-8")
        index_temporary.replace(index_path)
        # Remove only owned, obsolete shard files after successful publication.
        for path in output_dir.glob("*.csv"):
            if re.fullmatch(r"[0-9a-f]{64}\.csv", path.name) and path.name not in expected:
                path.unlink()
        totals[state["code"]] = count
    return totals


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path("public/data"))
    args = parser.parse_args()
    for state, count in build_partitions(args.data_root).items():
        print(f"{state}: partitioned {count:,} bidder-price rows by contract")


if __name__ == "__main__":
    main()
