#!/usr/bin/env python3
import argparse
import fnmatch
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def parse_cli_args() -> argparse.Namespace:
    """Parses command line arguments with extended controls and exclusion options."""
    parser = argparse.ArgumentParser(
        prog="dSearch.py",
        description="A high-performance multi-file text search, slicing, and filtering tool.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Search multi-word query across Python files, excluding tests and venv
  python dSearch.py -q "def process_data" -f "*.py" -r --exclude-dir venv tests

  # Search and pull full code blocks for a function with wildcard support
  python dSearch.py -d "../studio" -r -s "def:register_*_operations" --color

  # Search symbols and output ONLY line ranges across parent directories
  python dSearch.py -d "../" -r -s "def:register_*_operations" -R

  # Find non-matching lines with line constraints and JSON output
  python dSearch.py -q "STATUS_OK" -v -f "*.txt" --start 10 --end 100 --json
        """,
    )

    # Core Query & Positional Commands
    parser.add_argument(
        "operation",
        nargs="?",
        default="search",
        choices=["s", "search", "help"],
        help="Command operation: 's' or 'search' (default: search).",
    )
    parser.add_argument(
        "-q",
        "--query",
        type=str,
        default=None,
        help="Text string or pattern to search for.",
    )
    parser.add_argument(
        "-s",
        "--symbol",
        type=str,
        default=None,
        metavar="[TYPE[:NAME]]",
        help="Streamlined symbol block search. TYPE can be 'def', 'class', 'function', or 'all'. Example: -s def:calculate_total or -s class",
    )

    # Target Selection & Inclusion Filters
    parser.add_argument(
        "-f",
        "--file",
        dest="file_pattern",
        type=str,
        default="*.*",
        help="File wildcard pattern (default: '*.*').",
    )
    parser.add_argument(
        "-d",
        "--dir",
        dest="target_dir",
        type=str,
        default=os.getcwd(),
        help="Base directory to search (default: current directory).",
    )
    parser.add_argument(
        "-r",
        "--recursive",
        action="store_true",
        help="Recursively search subdirectories.",
    )
    parser.add_argument(
        "--hidden",
        action="store_true",
        help="Include hidden files and dotdirectories.",
    )

    # Exclusion Filters
    parser.add_argument(
        "--exclude",
        nargs="+",
        action="extend",
        default=[],
        metavar="PATTERN",
        help="Exclude files matching wildcard pattern(s) (accepts multiple values space-separated or repeated flags).",
    )
    parser.add_argument(
        "--exclude-dir",
        nargs="+",
        action="extend",
        default=[],
        metavar="DIR_NAME",
        help="Exclude directories by name or pattern(s) (accepts multiple values space-separated or repeated flags).",
    )

    # Line Range Slicing
    parser.add_argument(
        "--start",
        "--start-line",
        dest="start_line",
        type=int,
        default=1,
        help="Start line number (1-indexed).",
    )
    parser.add_argument(
        "--end",
        "--end-line",
        dest="end_line",
        type=int,
        default=None,
        help="End line number (1-indexed).",
    )

    # Search & Engine Controls
    parser.add_argument(
        "-c",
        "--context",
        type=int,
        default=0,
        help="Number of surrounding context lines to show per match.",
    )
    parser.add_argument(
        "--regex", action="store_true", help="Treat query as a regular expression."
    )
    parser.add_argument(
        "-m",
        "--multiline",
        action="store_true",
        help="Enable multi-line regex matching across file line breaks (slurps entire file).",
    )
    parser.add_argument(
        "-w",
        "--word-regexp",
        action="store_true",
        help="Force match to whole words only.",
    )
    parser.add_argument(
        "-v",
        "--invert-match",
        action="store_true",
        help="Invert match: select non-matching lines.",
    )
    parser.add_argument(
        "-i",
        "--case-sensitive",
        action="store_false",
        dest="case_insensitive",
        default=True,
        help="Enable case-sensitive search (defaults to case-insensitive).",
    )

    # Performance Controls & Limits
    parser.add_argument(
        "-M",
        "--max-matches",
        type=int,
        default=None,
        metavar="N",
        help="Stop searching inside a file after N hits.",
    )
    parser.add_argument(
        "--max-size",
        type=str,
        default=None,
        help="Skip files larger than size (e.g., 500K, 10M, 1G).",
    )
    parser.add_argument(
        "-j",
        "--threads",
        type=int,
        default=1,
        help="Number of parallel worker threads.",
    )

    # Formatting & Output Controls
    parser.add_argument(
        "-l",
        "--files-with-matches",
        action="store_true",
        help="Only print filenames of files that contain matches.",
    )
    parser.add_argument(
        "-R",
        "--range-only",
        action="store_true",
        help="Print only line ranges for multiline matches instead of extracting full content.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output results as machine-readable JSON objects.",
    )
    parser.add_argument(
        "--no-filename",
        action="store_true",
        help="Suppress printing the filename on matching lines.",
    )
    parser.add_argument(
        "--color",
        action="store_true",
        help="Highlight matching text in ANSI blue/bold in terminal.",
    )

    return parser.parse_args()


def parse_symbol_arg(symbol_str: str) -> tuple[str, str]:
    """
    Parses symbol input string into (type_pattern, name_pattern).
    Converts glob wildcard '*' inside symbol names to regex '.*'.
    """
    valid_types = {"def", "class", "function", "all"}
    parts = symbol_str.split(":", 1)

    if len(parts) == 2:
        stype, sname = parts[0].strip().lower(), parts[1].strip()
        stype_pattern = "(def|class|function)" if stype == "all" else stype
        sname_pattern = sname if sname else r"\w+"
    else:
        val = parts[0].strip()
        if val.lower() in valid_types:
            stype_pattern = "(def|class|function)" if val.lower() == "all" else val.lower()
            sname_pattern = r"\w+"
        else:
            stype_pattern = "(def|class|function)"
            sname_pattern = val if val else r"\w+"

    # Convert user-entered wildcard '*' to regex '.*' while preserving explicit regex patterns
    if "*" in sname_pattern and ".*" not in sname_pattern:
        sname_pattern = sname_pattern.replace("*", r"\w*")

    return stype_pattern, sname_pattern


def build_symbol_regex(symbol_type: str, symbol_name: str) -> str:
    """Constructs the multiline symbol block search regular expression."""
    type_group = symbol_type if symbol_type.startswith("(") else f"({symbol_type})"
    return rf"{type_group}\s+{symbol_name}\b[\s\S]*?(?::[ \t]*\n(?:[ \t]+.+\n*)+|\{{[\s\S]*?\n\}})"


def parse_size_str(size_str: str | None) -> int | None:
    """Converts human-readable size limits (e.g., 10M, 500K) into byte counts."""
    if not size_str:
        return None
    units = {"K": 1024, "M": 1024**2, "G": 1024**3}
    match = re.match(r"^(\d+(?:\.\d+)?)\s*([KMG])?B?$", size_str.upper())
    if not match:
        print(f"[ERROR] Invalid size limit format: {size_str}", file=sys.stderr)
        return None
    val, unit = match.groups()
    multiplier = units.get(unit, 1)
    return int(float(val) * multiplier)


def is_binary_file(file_path: Path, block_size: int = 1024) -> bool:
    """Detects binary files by checking for NULL bytes in the initial chunk."""
    try:
        with open(file_path, "rb") as f:
            chunk = f.read(block_size)
            return b"\x00" in chunk
    except OSError:
        return True


def collect_files(
    base_dir: Path,
    file_pattern: str,
    recursive: bool,
    show_hidden: bool,
    max_size_bytes: int | None,
    exclude_patterns: list[str],
    exclude_dirs: list[str],
) -> list[Path]:
    """Finds target files while enforcing directory/file exclusions and limits."""
    base_dir = base_dir.resolve()
    if not base_dir.exists() or not base_dir.is_dir():
        print(f"[ERROR] Directory not found: {base_dir}", file=sys.stderr)
        return []

    pattern_path = Path(file_pattern)
    if len(pattern_path.parts) > 1:
        base_dir = (base_dir / pattern_path.parent).resolve()
        file_pattern = pattern_path.name

    if not base_dir.exists():
        print(f"[ERROR] Directory not found: {base_dir}", file=sys.stderr)
        return []

    files = []

    # os.walk with in-place pruning: hidden and excluded directories are never
    # entered, so node_modules / target / .git cost nothing. (rglob walked all of
    # them and only filtered afterwards.) Binary detection moved to process_file,
    # where it runs in the worker threads instead of serially here.
    for root, dirnames, filenames in os.walk(base_dir, followlinks=False):
        dirnames[:] = [
            d
            for d in dirnames
            if (show_hidden or not d.startswith("."))
            and not any(fnmatch.fnmatch(d, ex_dir) for ex_dir in exclude_dirs)
        ]
        if not recursive:
            dirnames[:] = []

        for name in filenames:
            if not show_hidden and name.startswith("."):
                continue
            if any(fnmatch.fnmatch(name, ex_pat) for ex_pat in exclude_patterns):
                continue
            if not fnmatch.fnmatch(name, file_pattern):
                continue

            path = Path(root) / name
            if max_size_bytes is not None:
                try:
                    if path.stat().st_size > max_size_bytes:
                        continue
                except OSError:
                    continue

            files.append(path)

    return sorted(files)


def build_matcher(
    query: str | None,
    is_regex: bool,
    case_insensitive: bool,
    word_boundary: bool,
    multiline: bool = False,
) -> re.Pattern | None:
    """Constructs a compiled regex matcher supporting multi-word strings and flags."""
    if query is None:
        return None

    flags = re.IGNORECASE if case_insensitive else 0
    if multiline:
        flags |= re.MULTILINE

    if is_regex:
        pattern_str = ".*" if query == "*" else query
    else:
        pattern_str = re.escape(query)

    if word_boundary:
        pattern_str = rf"\b{pattern_str}\b"

    try:
        return re.compile(pattern_str, flags)
    except re.error as err:
        print(f"[ERROR] Invalid Regex pattern '{query}': {err}", file=sys.stderr)
        return None


def format_display_path(file_path: Path, cwd: Path) -> str:
    """Creates standard relative paths for UI output."""
    try:
        return str(file_path.relative_to(cwd))
    except ValueError:
        return str(file_path)


def highlight_matches(text: str, matcher: re.Pattern) -> str:
    """Wraps matched regex groups in ANSI escape sequences."""
    return matcher.sub(lambda m: f"\033[1;34m{m.group(0)}\033[0m", text)


def process_file_multiline(
    file_path: Path, cwd: Path, args: argparse.Namespace, matcher: re.Pattern
) -> list[str]:
    """Processes entire file content at once to support matches across newlines."""
    display_name = format_display_path(file_path, cwd)
    output_lines: list[str] = []

    if is_binary_file(file_path):
        return output_lines

    try:
        with open(file_path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()
    except Exception as e:
        output_lines.append(f"[WARN] Could not read file {display_name}: {e}")
        return output_lines

    matches = list(matcher.finditer(content))
    if args.max_matches and len(matches) > args.max_matches:
        matches = matches[: args.max_matches]

    if not matches:
        return output_lines

    # File List Mode without range-only: standard -l behavior
    if args.files_with_matches and not args.range_only:
        output_lines.append(display_name)
        return output_lines

    for match in matches:
        matched_text = match.group(0)
        start_line = content[: match.start()].count("\n") + 1
        end_line = content[: match.end()].count("\n") + 1

        # Range-Only mode (-R) suppresses the full block content
        if args.range_only:
            line_fmt = f"{start_line}-{end_line}" if start_line != end_line else f"{start_line}"
            if args.json:
                output_lines.append(
                    json.dumps(
                        {
                            "file": display_name,
                            "start_line": start_line,
                            "end_line": end_line,
                        }
                    )
                )
            elif args.no_filename:
                output_lines.append(f"{line_fmt}")
            else:
                output_lines.append(f"{display_name}:{line_fmt}")
            continue

        rendered_text = (
            highlight_matches(matched_text, matcher) if args.color else matched_text
        )

        if args.json:
            output_lines.append(
                json.dumps(
                    {
                        "file": display_name,
                        "line": start_line,
                        "end_line": end_line,
                        "content": matched_text,
                    }
                )
            )
        elif args.no_filename:
            output_lines.append(f"{start_line}:\n{rendered_text}")
        else:
            output_lines.append(f"{display_name}:{start_line}:\n{rendered_text}")

    return output_lines


def process_file(
    file_path: Path, cwd: Path, args: argparse.Namespace, matcher: re.Pattern | None
) -> list[str]:
    """Processes file content using memory-safe streaming or multi-line matching."""
    if args.multiline and matcher is not None:
        return process_file_multiline(file_path, cwd, args, matcher)

    display_name = format_display_path(file_path, cwd)
    output_lines: list[str] = []

    # Binary files are skipped here (in the worker threads), not while walking.
    if is_binary_file(file_path):
        return output_lines

    has_range = (
        args.start_line > 1
        or args.end_line is not None
        or (args.start_line != 1 and args.query is None)
    )
    s_line = max(1, args.start_line)
    e_line = args.end_line

    # Mode 1: No Query & No Range Slicing -> Return path only
    if matcher is None and not has_range:
        output_lines.append(display_name)
        return output_lines

    # Stream file line-by-line to handle large files efficiently
    matched_entries: list[tuple[int, str]] = []
    line_buffer: dict[int, str] = {}

    try:
        with open(file_path, "r", encoding="utf-8", errors="replace") as f:
            for i, raw_line in enumerate(f, start=1):
                if i < s_line:
                    continue
                if e_line is not None and i > e_line:
                    break

                line_str = raw_line.rstrip("\r\n")

                # Cache lines if context printing is needed
                if args.context > 0:
                    line_buffer[i] = line_str

                # Mode 2: Range Slicing without search query
                if matcher is None and has_range:
                    matched_entries.append((i, line_str))
                    continue

                # Mode 3 & 4: Match Evaluation
                is_match = bool(matcher.search(line_str))
                if args.invert_match:
                    is_match = not is_match

                if is_match:
                    matched_entries.append((i, line_str))
                    if args.max_matches and len(matched_entries) >= args.max_matches:
                        break

    except Exception as e:
        output_lines.append(f"[WARN] Could not read file {display_name}: {e}")
        return output_lines

    if not matched_entries:
        return output_lines

    # File List Mode (-l / --files-with-matches)
    if args.files_with_matches:
        output_lines.append(display_name)
        return output_lines

    # Rendering: No Context
    if args.context == 0:
        for line_num, line_str in matched_entries:
            content = (
                highlight_matches(line_str, matcher)
                if (args.color and matcher and not args.invert_match)
                else line_str
            )
            if args.json:
                output_lines.append(
                    json.dumps(
                        {"file": display_name, "line": line_num, "content": line_str}
                    )
                )
            elif args.no_filename:
                output_lines.append(f"{line_num}:{content}")
            else:
                output_lines.append(f"{display_name}:{line_num}:{content}")
        return output_lines

    # Rendering: With Context Lines
    printed_lines = set()
    hit_set = {num for num, _ in matched_entries}

    for hit_num, _ in matched_entries:
        c_start = max(s_line, hit_num - args.context)
        c_end = (
            hit_num + args.context
            if e_line is None
            else min(e_line, hit_num + args.context)
        )

        for cur in range(c_start, c_end + 1):
            if cur not in line_buffer or cur in printed_lines:
                continue
            printed_lines.add(cur)

            line_str = line_buffer[cur]
            is_hit = cur in hit_set
            content = (
                highlight_matches(line_str, matcher)
                if (is_hit and args.color and matcher and not args.invert_match)
                else line_str
            )

            if args.json:
                output_lines.append(
                    json.dumps(
                        {
                            "file": display_name,
                            "line": cur,
                            "is_match": is_hit,
                            "content": line_str,
                        }
                    )
                )
            else:
                prefix = "" if args.no_filename else f"{display_name}:"
                match_tag = ":[MATCH]:" if is_hit else ":"
                output_lines.append(f"{prefix}{cur}{match_tag}{content}")

    return output_lines


def main() -> None:
    args = parse_cli_args()

    if args.operation == "help":
        return

    # Process symbol option if provided
    if args.symbol:
        stype, sname = parse_symbol_arg(args.symbol)
        args.query = build_symbol_regex(stype, sname)
        args.regex = True
        args.multiline = True

    # Automatically enable recursive traversal when specifying non-root directories
    if args.target_dir != "." and not args.recursive:
        args.recursive = True

    cwd = Path.cwd()
    base_dir = (cwd / Path(args.target_dir)).resolve()
    max_bytes = parse_size_str(args.max_size)

    target_files = collect_files(
        base_dir=base_dir,
        file_pattern=args.file_pattern,
        recursive=args.recursive,
        show_hidden=args.hidden,
        max_size_bytes=max_bytes,
        exclude_patterns=args.exclude,
        exclude_dirs=args.exclude_dir,
    )

    matcher = build_matcher(
        query=args.query,
        is_regex=args.regex,
        case_insensitive=args.case_insensitive,
        word_boundary=args.word_regexp,
        multiline=args.multiline,
    )

    if args.query is not None and matcher is None:
        sys.exit(1)

    # Thread Pool Execution for handling large file sets
    if args.threads > 1:
        with ThreadPoolExecutor(max_workers=args.threads) as executor:
            futures = [
                executor.submit(process_file, file_path, cwd, args, matcher)
                for file_path in target_files
            ]
            for future in futures:
                for line in future.result():
                    print(line, flush=True)
    else:
        for file_path in target_files:
            for line in process_file(file_path, cwd, args, matcher):
                print(line, flush=True)


if __name__ == "__main__":
    main()