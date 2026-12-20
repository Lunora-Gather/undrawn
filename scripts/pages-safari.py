"""Exercise the static Pages build on an isolated macOS runner."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as conditions
from selenium.webdriver.support.ui import WebDriverWait


def play(browser, url):
    wait = WebDriverWait(browser, 60)

    def click(selector):
        wait.until(conditions.element_to_be_clickable((By.CSS_SELECTOR, selector))).click()

    def level_two():
        wait.until(conditions.text_to_be_present_in_element((By.ID, "level-title"), "回响"))

    browser.get(url)
    click("#menu-start")
    click('.pixel[data-view="F"][data-a="1"][data-b="0"]')
    click("#commit")
    click("#next")
    level_two()
    browser.refresh()
    click("#menu-continue")
    level_two()
    print("Safari reached level 02 and resumed it after reload.")


with TemporaryDirectory() as root:
    Path(root, "undrawn").symlink_to(Path("dist").resolve(), target_is_directory=True)
    handler = partial(SimpleHTTPRequestHandler, directory=root)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with webdriver.Safari() as browser:
            try:
                play(browser, f"http://127.0.0.1:{server.server_port}/undrawn/")
            except Exception:
                print(browser.find_element(By.TAG_NAME, "body").text[:800])
                raise
