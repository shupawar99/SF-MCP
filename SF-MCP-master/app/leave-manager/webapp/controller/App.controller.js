sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/m/MessageBox",
  "sap/m/MessageToast",
  "sap/base/strings/formatMessage"
], function (Controller, JSONModel, Filter, FilterOperator, MessageBox, MessageToast, formatMessage) {
  "use strict";

  /** Local JS Date -> 'YYYY-MM-DD' (what the CAP actions expect). */
  function toIso(date) {
    if (!date) { return null; }
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  /** A2A endpoint of the agent (@agent on LeaveManagementService). */
  var AGENT_URL = "/a2a/leave-management";

  function newId() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
  }

  /** Text of an A2A result: status message, else first artifact. */
  function resultText(result) {
    var parts = (result && ((result.status && result.status.message && result.status.message.parts) ||
      (result.artifacts && result.artifacts[0] && result.artifacts[0].parts))) || [];
    return parts.filter(function (p) { return p.kind === "text" || p.text; }).map(function (p) { return p.text; }).join("");
  }

  /** The action the agent wants to run while waiting for approval (HITL), as readable text. */
  function pendingActionText(result) {
    var parts = (result && result.status && result.status.message && result.status.message.parts) || [];
    var data = parts.filter(function (p) { return p.kind === "data"; }).map(function (p) { return p.data; })[0];
    var req = data && data.actionRequests && data.actionRequests[0];
    return req ? req.name + "\n" + JSON.stringify(req.args, null, 2) : "";
  }

  function emptyForm() {
    return { userId: "", timeType: "", start: null, end: null, externalCode: "" };
  }

  return Controller.extend("sf.leave.manager.controller.App", {
    formatMessage: formatMessage,

    onInit: function () {
      this.getView().setModel(new JSONModel({ busy: false }), "view");
      this.getView().setModel(new JSONModel(emptyForm()), "form");
      this.getView().setModel(new JSONModel({
        gen: { userIds: "", timeType: "", start: null, end: null },
        rows: [{ userId: "", timeType: "", startDate: "", endDate: "", externalCode: "" }],
        result: null
      }), "bulk");
      this.getView().setModel(new JSONModel({ messages: [], input: "", busy: false, contextId: null, taskId: null }), "chat");
    },

    _text: function (key, args) {
      return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(key, args);
    },

    formatStatusState: function (status) {
      switch (status) {
        case "APPROVED": return "Success";
        case "PENDING": case "PENDING_CANCELLATION": return "Warning";
        case "REJECTED": return "Error";
        default: return "None";
      }
    },

    /** Extracts the CAP / SuccessFactors error message from an OData V4 error. */
    _showError: function (err) {
      var msg = (err && (err.error && err.error.message)) || (err && err.message) || String(err);
      MessageBox.error(msg);
    },

    /** Shows the total ($count) in the table header title. */
    onTableUpdated: function (oEvent) {
      var table = oEvent.getSource();
      var isTypes = table.getId().endsWith("typesTable");
      var total = oEvent.getParameter("total");
      this.byId(isTypes ? "typesTitle" : "leavesTitle")
        .setText(this._text(isTypes ? "tabLeaveTypes" : "tabLeaves") + (total !== undefined ? " (" + total + ")" : ""));
    },

    // ------------------------------------------------------------ Leave Types
    onTypeSearch: function (oEvent) {
      var q = (oEvent.getParameter("newValue") ?? oEvent.getParameter("query") ?? "").trim();
      var filters = q ? [new Filter({
        filters: [
          new Filter("externalName", FilterOperator.Contains, q),
          new Filter("externalCode", FilterOperator.Contains, q)
        ],
        and: false
      })] : [];
      this.byId("typesTable").getBinding("items").filter(filters);
    },

    // --------------------------------------------------------- Employee Leaves
    onSearchLeaves: function () {
      var filters = [];
      var userId = this.byId("fUserId").getValue().trim();
      var timeType = this.byId("fTimeType").getSelectedKey();
      var status = this.byId("fStatus").getSelectedKey();
      var period = this.byId("fPeriod");
      if (userId) { filters.push(new Filter("userId", FilterOperator.EQ, userId)); }
      if (timeType) { filters.push(new Filter("timeType", FilterOperator.EQ, timeType)); }
      if (status) { filters.push(new Filter("approvalStatus", FilterOperator.EQ, status)); }
      if (period.getDateValue()) {
        // leaves overlapping the selected period
        filters.push(new Filter("endDate", FilterOperator.GE, toIso(period.getDateValue())));
        filters.push(new Filter("startDate", FilterOperator.LE, toIso(period.getSecondDateValue() || period.getDateValue())));
      }
      this.byId("leavesTable").getBinding("items").filter(filters.length ? new Filter({ filters: filters, and: true }) : []);
    },

    onClearLeaves: function () {
      this.byId("fUserId").setValue("");
      this.byId("fTimeType").setSelectedKey("");
      this.byId("fStatus").setSelectedKey("");
      this.byId("fPeriod").setDateValue(null).setSecondDateValue(null);
      this.onSearchLeaves();
    },

    onRefreshLeaves: function () {
      this.byId("leavesTable").getBinding("items").refresh();
    },

    // ---------------------------------------------------------- Single upsert
    _callAction: function (name, params) {
      var oAction = this.getView().getModel().bindContext("/" + name + "(...)");
      Object.keys(params).forEach(function (k) { oAction.setParameter(k, params[k]); });
      return oAction.invoke ? oAction.invoke().then(function () { return oAction.getBoundContext().getObject(); })
        : oAction.execute().then(function () { return oAction.getBoundContext().getObject(); });
    },

    onUpsertSingle: function () {
      var form = this.getView().getModel("form").getData();
      if (!form.userId || !form.timeType || !form.start) {
        MessageToast.show(this._text("msgMissingFields"));
        return;
      }
      var params = {
        userId: form.userId.trim(),
        timeType: form.timeType,
        startDate: toIso(form.start),
        endDate: toIso(form.end || form.start)
      };
      if (form.externalCode && form.externalCode.trim()) { params.externalCode = form.externalCode.trim(); }

      var viewModel = this.getView().getModel("view");
      viewModel.setProperty("/busy", true);
      this._callAction("upsertLeave", params).then(function (result) {
        MessageBox.success(this._text("msgSingleOk", [result.externalCode, result.editStatus || result.status]));
        this.getView().getModel("form").setData(emptyForm());
        this.onRefreshLeaves();
      }.bind(this)).catch(this._showError.bind(this)).finally(function () {
        viewModel.setProperty("/busy", false);
      });
    },

    // ------------------------------------------------------------ Bulk upsert
    onAddRow: function () {
      var model = this.getView().getModel("bulk");
      var rows = model.getProperty("/rows").slice();
      rows.push({ userId: "", timeType: "", startDate: "", endDate: "", externalCode: "" });
      model.setProperty("/rows", rows);
    },

    onRemoveRows: function () {
      var table = this.byId("bulkTable");
      var selected = table.getSelectedContexts("bulk").map(function (c) { return c.getObject(); });
      if (!selected.length) { MessageToast.show(this._text("msgNoRowsSelected")); return; }
      var model = this.getView().getModel("bulk");
      model.setProperty("/rows", model.getProperty("/rows").filter(function (r) { return selected.indexOf(r) < 0; }));
      table.removeSelections(true);
    },

    onGenerateRows: function () {
      var model = this.getView().getModel("bulk");
      var gen = model.getProperty("/gen");
      var ids = (gen.userIds || "").split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (!ids.length || !gen.timeType || !gen.start) {
        MessageToast.show(this._text("msgMissingFields"));
        return;
      }
      var start = toIso(gen.start), end = toIso(gen.end || gen.start);
      var rows = model.getProperty("/rows").filter(function (r) { return r.userId || r.timeType || r.startDate; });
      ids.forEach(function (id) {
        rows.push({ userId: id, timeType: gen.timeType, startDate: start, endDate: end, externalCode: "" });
      });
      model.setProperty("/rows", rows);
    },

    onUpsertBulk: function () {
      var model = this.getView().getModel("bulk");
      var leaves = model.getProperty("/rows")
        .filter(function (r) { return r.userId || r.timeType || r.startDate || r.endDate; })
        .map(function (r) {
          var l = { userId: (r.userId || "").trim(), timeType: r.timeType, startDate: r.startDate, endDate: r.endDate || r.startDate };
          if (r.externalCode && r.externalCode.trim()) { l.externalCode = r.externalCode.trim(); }
          return l;
        });
      if (!leaves.length) { MessageToast.show(this._text("msgBulkEmpty")); return; }

      var viewModel = this.getView().getModel("view");
      viewModel.setProperty("/busy", true);
      model.setProperty("/result", null);
      this._callAction("upsertBulkLeaves", { leaves: leaves }).then(function (result) {
        model.setProperty("/result", result);
        if (result.failed === 0) {
          MessageToast.show(this._text("titleResults", [result.succeeded, result.failed]));
        }
        this.onRefreshLeaves();
      }.bind(this)).catch(this._showError.bind(this)).finally(function () {
        viewModel.setProperty("/busy", false);
      });
    },

    // ------------------------------------------------------------ AI Assistant
    // Talks to the A2A agent of LeaveManagementService with plain fetch (JSON-RPC
    // message/send). Writes (upsertLeave / upsertBulkLeaves) are @agent.hitl, so the
    // agent pauses with state "input-required" until the user approves.
    _addChat: function (role, text, details) {
      var model = this.getView().getModel("chat");
      model.setProperty("/messages", model.getProperty("/messages").concat([{ role: role, text: text, details: details || "" }]));
      setTimeout(function () {
        var items = this.byId("chatList").getItems();
        if (items.length) { items[items.length - 1].getDomRef() && items[items.length - 1].getDomRef().scrollIntoView({ block: "end" }); }
      }.bind(this), 0);
    },

    /** CSRF token for the App Router (production); CAP itself ignores it locally. */
    _csrfToken: function () {
      if (this._csrf !== undefined) { return Promise.resolve(this._csrf); }
      return fetch(AGENT_URL + "/.well-known/agent-card.json", { headers: { "X-CSRF-Token": "Fetch" }, credentials: "include" })
        .then(function (r) {
          var token = r.headers.get("X-CSRF-Token");
          if (r.ok) { this._csrf = token; } // don't remember a failed (e.g. 401) attempt
          return token;
        }.bind(this))
        .catch(function () { return null; });
    },

    _sendToAgent: function (text, taskId) {
      var chat = this.getView().getModel("chat");
      var message = { kind: "message", role: "user", messageId: newId(), parts: [{ kind: "text", text: text }] };
      if (chat.getProperty("/contextId")) { message.contextId = chat.getProperty("/contextId"); }
      if (taskId) { message.taskId = taskId; }
      chat.setProperty("/busy", true);

      return this._csrfToken().then(function (token) {
        var headers = { "Content-Type": "application/json" };
        if (token) { headers["X-CSRF-Token"] = token; }
        return fetch(AGENT_URL, {
          method: "POST", headers: headers, credentials: "include",
          body: JSON.stringify({ jsonrpc: "2.0", id: newId(), method: "message/send", params: { message: message } })
        });
      }).then(function (resp) {
        if (resp.status === 403) { this._csrf = undefined; }
        if (!resp.ok) { throw new Error(resp.status + " " + resp.statusText); }
        return resp.json();
      }.bind(this)).then(function (envelope) {
        if (envelope.error) { throw new Error(envelope.error.message || "Agent request failed"); }
        var result = envelope.result || {};
        if (result.contextId) { chat.setProperty("/contextId", result.contextId); }
        var state = result.status && result.status.state;
        if (state === "input-required") {
          chat.setProperty("/taskId", result.id);
          this._addChat("agent", resultText(result) || this._text("chatApprovalHint"), pendingActionText(result));
          return;
        }
        chat.setProperty("/taskId", null);
        if (state === "failed") {
          this._addChat("error", resultText(result) || this._text("chatFailed"));
          return;
        }
        this._addChat("agent", resultText(result) || this._text("chatNoAnswer"));
        // the agent may have changed data in SuccessFactors
        this.onRefreshLeaves();
      }.bind(this)).catch(function (err) {
        this._addChat("error", err.message || String(err));
      }.bind(this)).finally(function () {
        chat.setProperty("/busy", false);
      });
    },

    onSendChat: function () {
      var chat = this.getView().getModel("chat");
      var text = (chat.getProperty("/input") || "").trim();
      if (!text || chat.getProperty("/busy")) { return; }
      chat.setProperty("/input", "");
      this._addChat("user", text);
      // a new message while approval is pending counts as rejection with a reason
      this._sendToAgent(text, chat.getProperty("/taskId"));
    },

    onApprove: function () {
      this._addChat("user", this._text("btnApprove"));
      this._sendToAgent("approve", this.getView().getModel("chat").getProperty("/taskId"));
    },

    onReject: function () {
      this._addChat("user", this._text("btnReject"));
      this._sendToAgent("reject", this.getView().getModel("chat").getProperty("/taskId"));
    },

    onNewChat: function () {
      this.getView().getModel("chat").setData({ messages: [], input: "", busy: false, contextId: null, taskId: null });
    }
  });
});
