"""Exercise the static Pages build on an isolated macOS runner."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from selenium import webdriver
from selenium.common.exceptions import (
    ElementClickInterceptedException,
    ElementNotInteractableException,
    StaleElementReferenceException,
)
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as conditions
from selenium.webdriver.support.ui import WebDriverWait


class PagesHandler(SimpleHTTPRequestHandler):
    """Match Pages caching for the engine's module and worker requests."""

    def end_headers(self):
        self.send_header("Cache-Control", "public, max-age=600")
        super().end_headers()


def capture_controls(browser, name):
    # Safari's viewport screenshot can be all white on hosted Macs even
    # when element snapshots work. Keep the visible editor for diagnosis.
    shell = browser.find_element(By.ID, "app-shell")
    if not shell.screenshot(f"safari-{name}-ui.png"):
        raise RuntimeError("Could not save the Safari editor snapshot")


def play(browser, url):
    # Hosted Macs without a WebGPU adapter can take over four minutes to
    # present the first frame. Only the two cold launches need this budget.
    transient = (ElementClickInterceptedException, ElementNotInteractableException, StaleElementReferenceException)
    wait = WebDriverWait(browser, 240, ignored_exceptions=transient)

    def click(selector, *, starting=False):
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

        waiter = WebDriverWait(browser, 360, ignored_exceptions=transient) if starting else wait
        waiter.until(activate, f"Waiting for {selector}")

    def level_two():
        wait.until(conditions.text_to_be_present_in_element((By.ID, "level-title"), "回响"))

    browser.get(url)
    click("#menu-start", starting=True)
    # This miniature is a safe example. No change here belongs to the game.
    before = browser.execute_script("return localStorage.getItem('undrawn.save.v1')")
    click("#rule-toggle")
    click('button[data-demo="T"]')
    wait.until(conditions.text_to_be_present_in_element((By.ID, "demo-result"), "无方块"))
    click('button[data-demo="T"]')
    wait.until(conditions.text_to_be_present_in_element((By.ID, "demo-result"), "有方块"))
    click("#rule-detail-close")
    if browser.execute_script("return localStorage.getItem('undrawn.save.v1')") != before:
        raise RuntimeError("The example changed the player's saved game")
    print("Safari verified the interactive example without editing the board.", flush=True)
    click('.pixel[data-view="F"][data-a="1"][data-b="0"]')
    click("#commit")
    click("#next")
    level_two()
    # A menu caption alone is insufficient. The restored grid should contain
    # the actual move and respond to another input on the second boot.
    cell = '.pixel[data-view="F"][data-a="1"][data-b="0"]'
    selected = (By.CSS_SELECTOR, cell + '[aria-pressed="true"]')
    click(cell)
    wait.until(conditions.visibility_of_element_located(selected))
    wait.until(lambda driver: driver.execute_script("""
        const save = JSON.parse(localStorage.getItem('undrawn.save.v1') || '{}');
        return save.resume?.id === '02' && save.resume.drafts.length > 1;
    """))
    capture_controls(browser, "draft")
    print("Reached level 02. Reloading in Safari", browser.capabilities.get("browserVersion"), flush=True)
    browser.refresh()
    wait.until(conditions.text_to_be_present_in_element((By.ID, "menu-continue-label"), "回响"))
    controlled = browser.execute_script("""
        return navigator.serviceWorker?.controller?.scriptURL || '';
    """)
    if not controlled.endswith('/undrawn/quick-start.js'):
        raise RuntimeError("Safari did not activate the Pages accelerator on the second boot")
    print("Safari activated the Pages accelerator.", flush=True)
    click("#menu-continue", starting=True)
    level_two()
    wait.until(conditions.visibility_of_element_located(selected))
    click("#undo")
    wait.until(conditions.visibility_of_element_located((By.CSS_SELECTOR, cell + '[aria-pressed="false"]')))
    click(cell)
    wait.until(conditions.visibility_of_element_located(selected))
    click("#locate-note")
    wait.until(conditions.visibility_of_element_located((
        By.CSS_SELECTOR, '.pixel[data-located][data-view="T"][data-a="1"][data-b="2"]',
    )))
    if not browser.find_elements(*selected):
        raise RuntimeError("The original draft disappeared when locating a conflict")
    if browser.find_element(By.ID, "commit").is_enabled():
        raise RuntimeError("An unresolved conflict enabled the rewrite button")
    capture_controls(browser, "resumed")
    if browser.find_element(By.ID, "tab-F").is_displayed():
        click("#tab-F")
    click("#more")
    click("#draft-clear")
    wait.until(conditions.visibility_of_element_located((By.CSS_SELECTOR, cell + '[aria-pressed="false"]')))
    click("#undo")
    wait.until(conditions.visibility_of_element_located(selected))
    print("Safari located the related cell, cleared the draft and undid that clear.", flush=True)
    # Test a separate canvas, leaving the game's rendering context untouched.
    # An unavailable compositor is distinct from a failure to restore a move.
    if not browser.execute_script("""
        try {
            const test = document.createElement('canvas');
            test.width = test.height = 4;
            const ctx = test.getContext('2d');
            ctx.fillStyle = '#287e72';
            ctx.fillRect(0, 0, 4, 4);
            return ctx.getImageData(1, 1, 1, 1).data[3] === 255;
        } catch { return false; }
    """):
        print("::warning::Safari cannot read an independent test canvas on this host. "
              "The interaction and save checks do not verify the 3D image.", flush=True)
    print("Safari resumed level 02, restored the draft, undid it and accepted another move.", flush=True)


with TemporaryDirectory() as root:
    Path(root, "undrawn").symlink_to(Path("artifacts/pages").resolve(), target_is_directory=True)
    handler = partial(PagesHandler, directory=root)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with webdriver.Safari() as browser:
            try:
                browser.set_window_size(960, 680)
                play(browser, f"http://127.0.0.1:{server.server_port}/undrawn/")
            except Exception:
                # The engine keeps the startup error inside collapsed details.
                # innerText alone only reveals the generic recovery message.
                print("Safari", browser.capabilities.get("browserVersion"), flush=True)
                print(browser.execute_script("""
                    const fatal = document.querySelector('#forgeax-fatal pre');
                    return {
                        screen: document.body.innerText.slice(0, 1500),
                        startupError: fatal?.textContent.slice(0, 1600) || '',
                        webgpu: !!navigator.gpu,
                    };
                """), flush=True)
                browser.save_screenshot("safari-error.png")
                raise
