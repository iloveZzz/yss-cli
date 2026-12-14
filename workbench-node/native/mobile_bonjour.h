#pragma once

#include <node_api.h>
#include <arpa/inet.h>
#include <dns_sd.h>
#include <net/if.h>
#include <poll.h>
#include <cstring>

// All DNS-SD operations, including callbacks and finalization, run on the Node thread.
struct PairService {
  DNSServiceRef ref = nullptr;
  DNSServiceErrorType status = kDNSServiceErr_NoError;

  void stop() {
    if (ref) DNSServiceRefDeallocate(ref);
    ref = nullptr;
  }

  static void registered(DNSServiceRef, DNSServiceFlags, DNSServiceErrorType error,
                         const char*, const char*, const char*, void* data) {
    static_cast<PairService*>(data)->status = error;
  }

  static void finalize(napi_env, void* data, void*) {
    auto service = static_cast<PairService*>(data);
    service->stop();
    delete service;
  }

  static napi_value pollOrStop(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arg, result;
    void* data;
    bool stop;
    if (napi_get_cb_info(env, info, &count, &arg, nullptr, &data) != napi_ok || count != 1 ||
        napi_get_value_bool(env, arg, &stop) != napi_ok) {
      napi_throw_type_error(env, nullptr, "Expected DNS-SD stop flag");
      return nullptr;
    }
    auto service = static_cast<PairService*>(data);
    if (!stop && service->ref) {
      pollfd fd{DNSServiceRefSockFD(service->ref), POLLIN, 0};
      int ready = poll(&fd, 1, 0);
      if (fd.fd < 0 || ready < 0 || (ready > 0 && (!(fd.revents & POLLIN) ||
          DNSServiceProcessResult(service->ref) != kDNSServiceErr_NoError)) ||
          service->status != kDNSServiceErr_NoError) stop = true;
    }
    if (stop) service->stop();
    return napi_get_boolean(env, service->ref != nullptr, &result) == napi_ok ? result : nullptr;
  }

  static napi_value start(napi_env env, napi_callback_info info) {
    size_t count = 3, size;
    char interface[IF_NAMESIZE + 1], name[14];
    napi_value args[3], result;
    uint32_t port;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
        napi_get_value_string_utf8(env, args[0], interface, sizeof(interface), &size) != napi_ok ||
        size < 3 || size >= IF_NAMESIZE || strncmp(interface, "en", 2) || strspn(interface + 2, "0123456789") != size - 2 ||
        napi_get_value_string_utf8(env, args[1], name, sizeof(name), &size) != napi_ok ||
        size != 12 || strncmp(name, "YSS-", 4) || strspn(name + 4, "0123456789ABCDEF") != 8 ||
        napi_get_value_uint32(env, args[2], &port) != napi_ok || !port || port > 65535) {
      napi_throw_type_error(env, nullptr, "Invalid local service");
      return nullptr;
    }
    const auto index = if_nametoindex(interface);
    // Zero means *all* interfaces, never a fallback for a disappearing network.
    if (!index) {
      napi_throw_error(env, nullptr, "Missing network interface");
      return nullptr;
    }
    auto service = new PairService();
    const unsigned char txt[] = {3, 'v', '=', '1'};
    if (DNSServiceRegister(&service->ref, kDNSServiceFlagsNoAutoRename, index, name,
                           "_yss-pair._tcp", "local.", nullptr, htons(port),
                           sizeof(txt), txt, registered, service) != kDNSServiceErr_NoError) {
      delete service;
      napi_throw_error(env, nullptr, "Unable to register local service");
      return nullptr;
    }
    if (napi_create_function(env, "pollOrStop", NAPI_AUTO_LENGTH, pollOrStop, service, &result) != napi_ok ||
        napi_add_finalizer(env, result, service, finalize, nullptr, nullptr) != napi_ok) {
      finalize(env, service, nullptr);
      return nullptr;
    }
    return result;
  }
};
