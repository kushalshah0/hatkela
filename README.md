<img src="data/icons/128.png" alt="" width="96">

# PalmDeck

See and control your Android phone from Linux. The phone in your palm, on a deck at your desk.

Open the phone's screen, or run single phone apps in their own windows, over USB or Wi-Fi. Record its screen, read its messages and notifications, and get its photos and files. It is a small GTK app on top of [scrcpy](https://github.com/Genymobile/scrcpy) and adb. Nothing has to be installed on the phone, but there is an optional app that lets the phone control the computer too.

In *Files*, search the phone's storage, memory card and USB drives, and look at pictures, PDFs, videos, sound and text before you save them. You can also rename, delete and make folders.

## Install

On Ubuntu 24.04 or newer (64-bit Intel or AMD), add the PalmDeck repository once:

```sh
curl -fsSL https://kushalshah0.github.io/palmdeck/palmdeck.gpg | sudo tee /etc/apt/keyrings/palmdeck.gpg > /dev/null
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/palmdeck.gpg] https://kushalshah0.github.io/palmdeck stable main" | sudo tee /etc/apt/sources.list.d/palmdeck.list
sudo apt update && sudo apt install palmdeck
```

New versions then come with your normal system updates.

Or download the `.deb` from [Releases](https://github.com/kushalshah0/palmdeck/releases) and run `sudo apt install ./palmdeck_*_amd64.deb`. This way does not update by itself.

## Run from source

Needs GJS, GTK 4 and libadwaita 1.5 or newer (Ubuntu 24.04 has them).

    ./scripts/get-scrcpy.sh   # once: downloads scrcpy 5.2 with adb
    ./palmdeck
    ./scripts/install-launcher.sh   # optional: adds it to your app list

On the phone, turn on **USB debugging** in Developer options. For Wi-Fi, turn on **Wireless debugging** and choose *Pair over Wi-Fi* in the app. On Samsung phones, turn off Auto Blocker if the setting is greyed out.

## Phone app

Optional, but recommended. *Add phone app* in the menu puts a small app on the phone and connects it to this computer over an encrypted link. **Wireless debugging is then off, except while you use it:** PalmDeck turns it on when you open the phone's screen, an app, the webcam, files, photos or messages, and off again a few minutes later.

Over the link, without debugging:

- notifications with their buttons, so you can answer messages from the desktop
- calls, battery, volume, music, *Ring* and *Silent*
- files both ways, and links and text from the phone's *Share* menu
- the clipboard: what you copy here is ready on the phone. For the other way, tap *Send clipboard* in the phone's quick settings (add it there once), because Android doesn't let apps read the clipboard in the background
- *Control my computer*: touchpad and keyboard, music and volume, slides, and commands you choose under *Phone commands* in the menu
- *Ring my computer*

The touchpad, keyboard and slides need GNOME. The phone can only run the commands on your list, but someone who holds your unlocked phone can type on your computer; turn *Let the phone app control this computer* off in the menu if you don't want that.

How the link works: the phone and this computer get each other's keys once, over adb, when you add the app. After that they only accept each other, and everything is encrypted with TLS. The app listens on port 47110 and only answers the network it is on. PalmDeck finds it with Avahi, which Ubuntu has by default; without it, a phone that got a new address is found with a cable.

After changing `phone/`, raise `phone/version` and run `scripts/build-phone-app.sh`. PalmDeck updates the app on phones.

## Alerts

PalmDeck shows the phone's new notifications, incoming calls (with *Silence* and *Decline*) and a low or full battery on your desktop. It keeps running when you close the window; choose *Quit* in the menu to stop it, or turn the alerts off there. *Open when I log in* starts it in the background.

Music on this computer pauses during a call and plays on after it.

## Clipboard

Text you copy here is ready to paste on the phone. Without the phone app it also works the other way, as long as debugging is on. Passwords that a password manager marks as secret are not shared. Turn it off with *Share the clipboard* in the menu.

## Webcam

*Webcam* turns the phone's camera into a camera named PalmDeck for video calls. It needs Android 12 or newer and the `v4l2loopback` driver, which comes with Ubuntu's kernels. The driver is off after a restart, so the first use asks for your password. Hold the phone sideways for a wide picture.

The phone's microphone comes along as *PalmDeck microphone* (turn it off in the menu). It needs PipeWire, which Ubuntu uses by default. Use headphones if others hear an echo.

## App icons

The phone draws its own app icons for PalmDeck through `helper/icons.jar`, a 2 KB program run over adb. After changing `helper/src`, rebuild it with `scripts/build-helper.sh`.

## Test

    gjs -m tests/parse.js     # reading adb and scrcpy output
    tests/ui.sh               # the window, with a fake phone

## Package

    ./scripts/build-deb.sh 0.1.0   # writes dist/palmdeck_0.1.0_amd64.deb

GitHub Actions tests and builds the same package on every push to `main`. Pushing a tag such as `v0.1.0` publishes it as a release.

## Licence

MIT, see [LICENSE](LICENSE). The package also contains [scrcpy](https://github.com/Genymobile/scrcpy) (Apache 2.0) and adb from Google's platform tools.
