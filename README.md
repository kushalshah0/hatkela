# Hatkela

See and control your Android phone from Linux. *Hatkela* (हत्केला) is Nepali for the palm of the hand.

Open the phone's screen, or run single phone apps in their own windows, over USB or Wi-Fi. It is a small GTK app on top of [scrcpy](https://github.com/Genymobile/scrcpy) and adb. Nothing is installed on the phone.

## Run

Needs GJS, GTK 4 and libadwaita 1.5 or newer (Ubuntu 24.04 has them).

    ./scripts/get-scrcpy.sh   # once: downloads scrcpy 5.2 with adb
    ./hatkela
    ./scripts/install-launcher.sh   # optional: adds it to your app list

On the phone, turn on **USB debugging** in Developer options. For Wi-Fi, turn on **Wireless debugging** and choose *Pair over Wi-Fi* in the app. On Samsung phones, turn off Auto Blocker if the setting is greyed out.

## Test

    gjs -m tests/parse.js     # reading adb and scrcpy output
    tests/ui.sh               # the window, with a fake phone
