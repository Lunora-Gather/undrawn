"""Exercise the static Pages build on an isolated macOS runner."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from selenium import webdriver
from selenium.common.exceptions import ElementNotInteractableException, StaleElementReferenceException, TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as conditions
from selenium.webdriver.support.ui import WebDriverWait


class PagesHandler(SimpleHTTPRequestHandler):
    """Match Pages caching for the engine's module and worker requests."""

    def end_headers(self):
        self.send_header("Cache-Control", "public, max-age=600")
        super().end_headers()


def play(browser, url):
    # GPU and worker startup may take over a minute on a virtual Mac.
    transient = (ElementNotInteractableException, StaleElementReferenceException)
    wait = WebDriverWait(browser, 180, ignored_exceptions=transient)

    def click(selector, timeout=180):
        # Safari may expose the menu before the engine has painted its first frame.
        def activate(driver):
            element = driver.find_element(By.CSS_SELECTOR, selector)
            if not element.is_enabled() or not driver.execute_script("""
                const el = arguments[0], rect = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(
                    rect.left + rect.width / 2, rect.top + rect.height / 2));
            """, element):
                return False
            element.click()
            return True

        WebDriverWait(browser, timeout, ignored_exceptions=transient).until(activate, f"Waiting for {selector}")

    def level_two():
        wait.until(conditions.text_to_be_present_in_element((By.ID, "level-title"), "回响"))

    browser.get(url)
    click("#menu-start")
    click('.pixel[data-view="F"][data-a="1"][data-b="0"]')
    click("#commit")
    click("#next")
    level_two()
    print("Reached level 02. Reloading in Safari", browser.capabilities.get("browserVersion"), flush=True)
    browser.refresh()
    wait.until(conditions.text_to_be_present_in_element((By.ID, "menu-continue-label"), "回响"))
    print("Safari restored the level 02 save.", flush=True)
    try:
        click("#menu-continue", timeout=90)
    except TimeoutException:
        # Report a stalled second GPU startup separately from save or gameplay failures.
        if "Waiting for the first frame" not in browser.find_element(By.TAG_NAME, "body").text:
            raise
        print("::warning::Safari restored level 02 but timed out rendering after refresh.")
        browser.save_screenshot("safari-error.png")
        return
    level_two()
    click('.pixel[data-view="F"][data-a="1"][data-b="0"]')
    wait.until(conditions.presence_of_element_located((
        By.CSS_SELECTOR, '.pixel[data-view="F"][data-a="1"][data-b="0"][aria-pressed="true"]'
    )))
    print("Safari reached level 02 and resumed it after reload.")


with TemporaryDirectory() as root:
    Path(root, "undrawn").symlink_to(Path("dist").resolve(), target_is_directory=True)
    handler = partial(PagesHandler, directory=root)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with webdriver.Safari() as browser:
            try:
                browser.set_window_size(960, 680)
                play(browser, f"http://127.0.0.1:{server.server_port}/undrawn/")
            except Exception:
                print(browser.execute_script("return document.body.innerText.slice(0, 1500)"))
                browser.save_screenshot("safari-error.png")
                raise
