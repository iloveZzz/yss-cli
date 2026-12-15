#include <node_api.h>

#ifdef _WIN32
#include <uv.h>
#else
#include <cerrno>
#include <sys/file.h>
#endif
#ifdef __APPLE__
#include <copyfile.h>
#include "mobile_bonjour.h"
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>
#include <array>
#include <cstring>
#include <string>
#endif

// Hold the same advisory lock as std::fs::File::try_lock in the Rust store.
// The caller owns the descriptor. Closing it releases the OS lock.
static napi_value TryLock(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  int32_t fd = -1;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok ||
      argc != 1 || napi_get_value_int32(env, args[0], &fd) != napi_ok || fd < 0) {
    napi_throw_type_error(env, nullptr, "Invalid lock descriptor");
    return nullptr;
  }
  bool locked = false;
#ifdef _WIN32
  // Resolve Node's file descriptor through the runtime that opened it.
  const HANDLE handle = uv_get_osfhandle(fd);
  if (handle == INVALID_HANDLE_VALUE) {
    napi_throw_error(env, nullptr, "Cannot open Windows lock handle");
    return nullptr;
  }
  OVERLAPPED offset = {};
  if (LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                 0, MAXDWORD, MAXDWORD, &offset)) {
    locked = true;
  } else if (GetLastError() != ERROR_LOCK_VIOLATION) {
    napi_throw_error(env, nullptr, "Cannot acquire Windows workbench lock");
    return nullptr;
  }
#else
  int result;
  do {
    result = flock(fd, LOCK_EX | LOCK_NB);
  } while (result < 0 && errno == EINTR);
  if (result == 0) {
    locked = true;
  } else if (errno != EWOULDBLOCK && errno != EAGAIN) {
    napi_throw_error(env, nullptr, "Cannot acquire workbench file lock");
    return nullptr;
  }
#endif
  napi_value output;
  if (napi_get_boolean(env, locked, &output) != napi_ok) return nullptr;
  return output;
}

#ifdef __APPLE__
namespace {
constexpr size_t TextLimit = 16 * 1024 * 1024;
constexpr int DirectoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC;

struct Descriptor {
  int fd;
  ~Descriptor() {
    if (fd >= 0) close(fd);
  }
};

struct Identity {
  uint64_t device;
  uint64_t inode;
  bool matches(const struct stat& info) const {
    return device == static_cast<uint64_t>(info.st_dev) && inode == info.st_ino;
  }
};

uint64_t changeTime(const struct stat& info) {
  return static_cast<uint64_t>(info.st_ctimespec.tv_sec) * 1000000000 + info.st_ctimespec.tv_nsec;
}

bool getString(napi_env env, napi_value arg, std::string& out) {
  char bytes[4097];
  size_t length = 0;
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, arg, nullptr, 0, &length) != napi_ok ||
      length == 0 || length >= sizeof(bytes) ||
      napi_get_value_string_utf8(env, arg, bytes, sizeof(bytes), &copied) != napi_ok ||
      copied != length || std::memchr(bytes, '\0', copied) != nullptr) return false;
  out.assign(bytes, copied);
  return true;
}

bool getIdentity(napi_env env, napi_value device, napi_value inode, Identity& out) {
  bool exactDevice = false;
  bool exactInode = false;
  return napi_get_value_bigint_uint64(env, device, &out.device, &exactDevice) == napi_ok &&
         napi_get_value_bigint_uint64(env, inode, &out.inode, &exactInode) == napi_ok &&
         exactDevice && exactInode;
}

bool safeName(const std::string& name) {
  return !name.empty() && name != "." && name != ".." &&
         name.find('/') == std::string::npos;
}

int openDirectory(const std::string& path) {
  if (path.front() != '/') return -1;
  int current = open("/", DirectoryFlags);
  for (size_t start = 1; current >= 0 && start < path.size();) {
    const size_t slash = path.find('/', start);
    const std::string name = path.substr(start, slash - start);
    const int next = safeName(name) ? openat(current, name.c_str(), DirectoryFlags) : -1;
    close(current);
    current = next;
    if (slash == std::string::npos) break;
    start = slash + 1;
  }
  return current;
}

bool currentDirectory(const std::string& path, const Identity& expected) {
  const Descriptor current{openDirectory(path)};
  struct stat info{};
  return current.fd >= 0 && fstat(current.fd, &info) == 0 && expected.matches(info);
}

bool contentMatches(int parent, const std::string& name, const Identity& identity,
                    const void* bytes, size_t size, struct stat* opened = nullptr) {
  const Descriptor file{openat(parent, name.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)};
  struct stat before{}, after{}, entry{};
  if (file.fd < 0 || fstat(file.fd, &before) < 0 || !S_ISREG(before.st_mode) ||
      !identity.matches(before) || before.st_nlink != 1 || before.st_uid != geteuid() ||
      (before.st_mode & 07000) != 0 || before.st_size != static_cast<off_t>(size)) return false;
  std::array<char, 16384> buffer{};
  size_t count = 0;
  while (count < size) {
    const ssize_t part = read(file.fd, buffer.data(), size - count < buffer.size() ? size - count : buffer.size());
    if (part < 0 && errno == EINTR) continue;
    if (part <= 0 || std::memcmp(buffer.data(), static_cast<const char*>(bytes) + count, part) != 0) return false;
    count += static_cast<size_t>(part);
  }
  if (fstat(file.fd, &after) < 0 || after.st_size != before.st_size ||
      before.st_mtimespec.tv_sec != after.st_mtimespec.tv_sec ||
      before.st_mtimespec.tv_nsec != after.st_mtimespec.tv_nsec ||
      before.st_ctimespec.tv_sec != after.st_ctimespec.tv_sec ||
      before.st_ctimespec.tv_nsec != after.st_ctimespec.tv_nsec ||
      fstatat(parent, name.c_str(), &entry, AT_SYMLINK_NOFOLLOW) < 0 ||
      !identity.matches(entry) || entry.st_nlink != 1 || entry.st_size != after.st_size ||
      entry.st_mode != after.st_mode || entry.st_uid != after.st_uid ||
      entry.st_mtimespec.tv_sec != after.st_mtimespec.tv_sec ||
      entry.st_mtimespec.tv_nsec != after.st_mtimespec.tv_nsec ||
      entry.st_ctimespec.tv_sec != after.st_ctimespec.tv_sec ||
      entry.st_ctimespec.tv_nsec != after.st_ctimespec.tv_nsec) return false;
  if (opened) *opened = before;
  return true;
}

bool putContents(int fd, const void* bytes, size_t size) {
  size_t offset = 0;
  while (offset < size) {
    const ssize_t part = write(fd, static_cast<const char*>(bytes) + offset, size - offset);
    if (part < 0 && errno == EINTR) continue;
    if (part <= 0) return false;
    offset += static_cast<size_t>(part);
  }
  return true;
}

const char* swapFile(const std::string& directory, const std::string& target, const std::string& temp,
                     const Identity& parentIdentity, const Identity& fileIdentity,
                     uint32_t expectedMode, uint64_t expectedChangeTime,
                     const void* before, size_t beforeSize, const void* after, size_t afterSize) {
  const Descriptor parent{openDirectory(directory)};
  struct stat entry{}, file{};
  if (parent.fd < 0 || fstat(parent.fd, &entry) < 0 || !parentIdentity.matches(entry) ||
      !contentMatches(parent.fd, target, fileIdentity, before, beforeSize, &file) ||
      static_cast<uint32_t>(file.st_mode) != expectedMode || changeTime(file) != expectedChangeTime ||
      (file.st_flags & (UF_IMMUTABLE | UF_APPEND | SF_IMMUTABLE | SF_APPEND | UF_COMPRESSED)) != 0 ||
      faccessat(parent.fd, target.c_str(), W_OK, AT_EACCESS | AT_SYMLINK_NOFOLLOW) < 0) return "changed";
  const Descriptor source{openat(parent.fd, target.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)};
  if (source.fd < 0 || fstat(source.fd, &entry) < 0 || !fileIdentity.matches(entry) ||
      changeTime(entry) != expectedChangeTime) return "changed";
  const gid_t group = file.st_gid;
  const uint32_t flags = file.st_flags;
  const Descriptor staged{openat(parent.fd, temp.c_str(),
    O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600)};
  if (staged.fd < 0) return "recoveryRequired";
  struct stat next{};
  if (fstat(staged.fd, &next) < 0 || !putContents(staged.fd, after, afterSize) ||
      (next.st_gid != group && fchown(staged.fd, static_cast<uid_t>(-1), group) < 0) ||
      fchmod(staged.fd, file.st_mode & 0777) < 0 ||
      fcopyfile(source.fd, staged.fd, nullptr, COPYFILE_ACL | COPYFILE_XATTR) < 0 ||
      (next.st_flags != flags && fchflags(staged.fd, flags) < 0) ||
      fsync(staged.fd) < 0 || fstat(staged.fd, &next) < 0 ||
      next.st_gid != group || next.st_flags != flags ||
      static_cast<uint32_t>(next.st_mode) != expectedMode || fsync(parent.fd) < 0) return "recoveryRequired";
  const Identity stagedId{static_cast<uint64_t>(next.st_dev), next.st_ino};
  const auto removeVerified = [&](const Identity& id, const void* bytes, size_t size) {
    return contentMatches(parent.fd, temp, id, bytes, size) && unlinkat(parent.fd, temp.c_str(), 0) == 0 &&
      fsync(parent.fd) == 0;
  };
  if (!currentDirectory(directory, parentIdentity) ||
      !contentMatches(parent.fd, target, fileIdentity, before, beforeSize, &file) ||
      static_cast<uint32_t>(file.st_mode) != expectedMode || changeTime(file) != expectedChangeTime ||
      faccessat(parent.fd, target.c_str(), W_OK, AT_EACCESS | AT_SYMLINK_NOFOLLOW) < 0 ||
      !contentMatches(parent.fd, temp, stagedId, after, afterSize)) {
    return removeVerified(stagedId, after, afterSize) ? "changed" : "recoveryRequired";
  }
  if (renameatx_np(parent.fd, temp.c_str(), parent.fd, target.c_str(), RENAME_SWAP) < 0) {
    return "recoveryRequired";
  }
  if (!currentDirectory(directory, parentIdentity) ||
      !contentMatches(parent.fd, target, stagedId, after, afterSize)) return "recoveryRequired";
  if (!contentMatches(parent.fd, temp, fileIdentity, before, beforeSize, &file) ||
      static_cast<uint32_t>(file.st_mode) != expectedMode || file.st_gid != group || file.st_flags != flags) {
    // The previous name was replaced or changed during the exchange. Put it back
    // without discarding its contents. Retain both names if rollback fails.
    if (renameatx_np(parent.fd, temp.c_str(), parent.fd, target.c_str(), RENAME_SWAP) < 0) {
      return "recoveryRequired";
    }
    return removeVerified(stagedId, after, afterSize) ? "changed" : "recoveryRequired";
  }
  if (fsync(parent.fd) < 0 || !removeVerified(fileIdentity, before, beforeSize)) return "recoveryRequired";
  return "completed";
}
}  // namespace

static napi_value ReplaceFile(napi_env env, napi_callback_info info) {
  size_t argc = 11;
  napi_value args[11];
  std::string directory, target, temp;
  Identity parentIdentity{}, fileIdentity{};
  void* before = nullptr;
  void* after = nullptr;
  size_t beforeSize = 0, afterSize = 0;
  uint32_t mode = 0;
  uint64_t changedAt = 0;
  bool exactChangeTime = false;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 11 ||
      !getString(env, args[0], directory) || !getString(env, args[1], target) ||
      !getString(env, args[2], temp) || !safeName(target) || !safeName(temp) || temp == target ||
      !getIdentity(env, args[3], args[4], parentIdentity) || !getIdentity(env, args[5], args[6], fileIdentity) ||
      napi_get_value_uint32(env, args[7], &mode) != napi_ok ||
      napi_get_value_bigint_uint64(env, args[8], &changedAt, &exactChangeTime) != napi_ok || !exactChangeTime ||
      napi_get_buffer_info(env, args[9], &before, &beforeSize) != napi_ok ||
      napi_get_buffer_info(env, args[10], &after, &afterSize) != napi_ok ||
      beforeSize > TextLimit || afterSize > TextLimit) {
    napi_throw_type_error(env, nullptr, "Invalid workbench replacement parameters");
    return nullptr;
  }
  const char* result = swapFile(directory, target, temp, parentIdentity, fileIdentity,
                                mode, changedAt, before, beforeSize, after, afterSize);
  napi_value value;
  return napi_create_string_utf8(env, result, NAPI_AUTO_LENGTH, &value) == napi_ok ? value : nullptr;
}
#endif

static napi_value Initialize(napi_env env, napi_value exports) {
  napi_value method;
  if (napi_create_function(env, "tryLock", NAPI_AUTO_LENGTH, TryLock, nullptr,
                           &method) != napi_ok ||
      napi_set_named_property(env, exports, "tryLock", method) != napi_ok) {
    return nullptr;
  }
#ifdef __APPLE__
  if (napi_create_function(env, "publishPairService", NAPI_AUTO_LENGTH, PairService::start, nullptr, &method) != napi_ok ||
      napi_set_named_property(env, exports, "publishPairService", method) != napi_ok) {
    return nullptr;
  }
  if (napi_create_function(env, "replaceFile", NAPI_AUTO_LENGTH, ReplaceFile, nullptr, &method) != napi_ok ||
      napi_set_named_property(env, exports, "replaceFile", method) != napi_ok) {
    return nullptr;
  }
#endif
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Initialize)
