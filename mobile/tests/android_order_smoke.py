"""Reorder four instances on a dedicated emulator. Resets the test-CA package."""
import argparse
import asyncio
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from uuid import uuid4

import aiohttp

from android_navigation_smoke import entries
from android_page_retention import nodes
from android_records_smoke import seed
from android_tabs_smoke import check, click_web, pick, prepare, tab
from android_webview_smoke import PACKAGE, emulator_adb, evaluate, launch, wait_for


async def handles(adb, expected):
    async with asyncio.timeout(15):
        while True:
            points = {}
            for node in await asyncio.to_thread(nodes, adb):
                label = node.get("content-desc", "")
                if node.get("package") == PACKAGE and label.startswith("移动 "):
                    left, top, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
                    points[label[3:]] = ((left + right) // 2, (top + bottom) // 2)
            if len(points) == len(expected):
                assert list(points) == [site["name"] for site in expected], list(points)
                return list(points.values())
            await asyncio.sleep(.2)


async def drag(adb, expected, start, end):
    positions = await handles(adb, expected)
    adb("shell", "input", "swipe", *map(str, (*positions[start], *positions[end])), "600")
    moved = expected.copy()
    moved.insert(end, moved.pop(start))
    return moved


async def check_drawer(ws, adb, expected, current):
    await click_web(ws, ".instance-drawer-trigger,.instance-picker")
    async with asyncio.timeout(15):
        while True:
            labels = [node.get("content-desc", "").splitlines()[0] for node in await asyncio.to_thread(nodes, adb)
                      if node.get("package") == PACKAGE and node.get("content-desc", "").startswith("Demo")]
            if labels:
                assert labels == [site["name"] + ("，当前实例" if site == current else "") for site in expected], labels
                return
            await asyncio.sleep(.2)


async def smoke(args):
    site = json.loads((args.lab / "instances.json").read_text())[1]
    origin = site["origin"]
    if urlsplit(origin).hostname != "10.0.2.2" or urlsplit(origin).scheme != "https" or site["password"]:
        raise ValueError("Expected the second HTTPS gateway with trusted proxy access")
    adb = emulator_adb(args.adb, args.serial)
    sites = [dict(id=str(uuid4()), name=f"Demo{i}", origin=f"https://demo{i}.example.invalid", sso=i == 0)
             for i in range(4)]
    current = sites[1]
    current["origin"] = origin
    sites[2] = dict(id=sites[2]["id"], name="Demo2", origin="http://127.0.0.1:39723",
                    ssh=dict(user="tester", host="example.invalid", port=22, remote="127.0.0.1",
                             web=8766, pin="SHA256:" + "a" * 43))
    seed(adb, args.lab, sites)
    launch(adb)
    await pick(adb, current["name"])
    async with aiohttp.ClientSession() as session:
        draft = "ordering-" + uuid4().hex
        async with tab(session, adb, origin) as ws:
            await wait_for(ws, "!!document.querySelector('#composer-input:not(:disabled)')")
            document = await prepare(ws, origin, "thread-1", draft, False)
            await check_drawer(ws, adb, sites, current)
            await pick(adb, "管理实例")

        await pick(adb, "调整顺序")
        await pick(adb, "移动 Demo1")
        await pick(adb, "上移")
        await handles(adb, [current, sites[0], *sites[2:]])
        await pick(adb, "取消")
        await pick(adb, "调整顺序")
        await handles(adb, await drag(adb, sites, 3, 0))
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        await pick(adb, "调整顺序")
        order = await drag(adb, sites, 1, 3)
        order = await drag(adb, order, 2, 0)
        await handles(adb, order)
        assert entries(adb) == sites
        await pick(adb, "完成")
        await pick(adb, "返回对话")
        assert entries(adb) == order
        print("Cancel and Back discarded drafts. Done preserved every entry including SSH metadata.", flush=True)

        async with tab(session, adb, origin) as ws:
            await wait_for(ws, "document.visibilityState==='visible'")
            assert await evaluate(ws, "performance.timeOrigin") == document
            await check(ws, "thread-1", draft, False)
            await check_drawer(ws, adb, order, current)
        adb("shell", "am", "force-stop", PACKAGE)
        launch(adb)
        async with tab(session, adb, origin) as ws:
            await check(ws, "thread-1", draft, False)
            await check_drawer(ws, adb, order, current)
            await pick(adb, "管理实例")
        await pick(adb, "调整顺序")
        await handles(adb, order)
        print("The same document resumed. Order, selection and composer draft survived a process restart.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab", type=Path)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    asyncio.run(smoke(parser.parse_args()))
