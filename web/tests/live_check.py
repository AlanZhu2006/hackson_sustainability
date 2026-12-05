import asyncio, sys
from playwright.async_api import async_playwright
BASE = "https://alanzhu2006.github.io/hackson_sustainability/"
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome", args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for name, vp, path in [("desk-globe", (1920, 1080), "web/"), ("mobile", (390, 844), "web/"), ("gauss", (1440, 900), "web/gaussian/?city=dubai")]:
            pg = await b.new_page(viewport={"width": vp[0], "height": vp[1]})
            errs = []
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(BASE + path, wait_until="domcontentloaded", timeout=60000)
            await pg.wait_for_timeout(14000)
            await pg.screenshot(path=f"tests/live-{name}.png")
            print(name, "errors:", errs[:5])
        await b.close()
asyncio.run(main())
