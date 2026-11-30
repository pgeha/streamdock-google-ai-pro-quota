/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />
/// <reference path="../shared/quota-pi.js" />

const $local = false, $back = false, $dom = {
    main: $('.sdpi-wrapper')
};

const controller = QuotaPI.createController('minimal');

const $propEvent = {
    didReceiveSettings() {
        controller.onSettings();
    },
    didReceiveGlobalSettings({ settings }) {
        controller.onGlobalSettings(settings);
    },
    sendToPropertyInspector(payload) {
        controller.onPluginMessage(payload);
    }
};