#include <unistd.h>
#include <sys/attr.h>
#include <sys/fsgetpath.h>
#include <sys/mount.h>
#include <uuid/uuid.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Device numbers can change when a volume is remounted. Persist its UUID instead.
static int volume_id(const struct statfs *mount, uuid_t id) {
    struct attrlist attrs = {
        .bitmapcount = ATTR_BIT_MAP_COUNT,
        .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID
    };
    struct { uint32_t length; uuid_t uuid; } result = {0};
    if (getattrlist(mount->f_mntonname, &attrs, &result, sizeof(result), 0) ||
        result.length != sizeof(result) || uuid_is_null(result.uuid)) return 0;
    uuid_copy(id, result.uuid);
    return 1;
}

int main(int argc, char **argv) {
    int identify = argc == 3 && strcmp(argv[1], "volume") == 0;
    uuid_t expected;
    if (!identify && (argc != 4 || strcmp(argv[1], "locate") || uuid_parse(argv[2], expected))) {
        return 1;
    }

    struct statfs *mounts;
    int count = getmntinfo(&mounts, MNT_NOWAIT);
    for (int i = 0; i < count; i++) {
        struct statfs *mount = &mounts[i];
        if (!(mount->f_flags & MNT_LOCAL)) continue;
        if (identify && mount->f_fsid.val[0] != strtol(argv[2], NULL, 10)) continue;
        uuid_t id;
        if (!volume_id(mount, id)) continue;
        if (identify) {
            uuid_string_t text;
            uuid_unparse_lower(id, text);
            fputs(text, stdout);
            return 0;
        }
        if (uuid_compare(id, expected)) continue;
        char path[4096];
        uint64_t inode = strtoull(argv[3], NULL, 10);
        if (!inode || fsgetpath(path, sizeof(path), &mount->f_fsid, inode) <= 0) return 1;
        printf("%d\n%s", mount->f_fsid.val[0], path);
        return 0;
    }
    return 1;
}
