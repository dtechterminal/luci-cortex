/* blobmsg for the test bench: the calls cortex-flowd makes, over json-c, so
 * its real ubus methods take JSON arguments and answer in JSON. Arguments of
 * the wrong type are dropped, as libubox does. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include <json-c/json.h>

enum { BLOBMSG_TYPE_UNSPEC, BLOBMSG_TYPE_ARRAY, BLOBMSG_TYPE_TABLE, BLOBMSG_TYPE_STRING,
       BLOBMSG_TYPE_INT64, BLOBMSG_TYPE_INT32, BLOBMSG_TYPE_INT8, BLOBMSG_TYPE_BOOL = BLOBMSG_TYPE_INT8 };

struct blob_attr;	/* a json_object */
struct blobmsg_policy { const char *name; int type; };
struct blob_buf { struct blob_attr *head; json_object *at[8]; int n; };

#define J(a) ((json_object *)(a))

static inline void blob_buf_init(struct blob_buf *b, int id)
{ (void)id; if (b->head) json_object_put(J(b->head)); b->n = 0; b->at[0] = json_object_new_object(); b->head = (struct blob_attr *)b->at[0]; }
static inline void blobmsg_put(struct blob_buf *b, const char *k, json_object *v)
{ if (json_object_is_type(b->at[b->n], json_type_array)) json_object_array_add(b->at[b->n], v); else json_object_object_add(b->at[b->n], k, v); }
static inline void *blobmsg_open(struct blob_buf *b, const char *k, json_object *v)
{ blobmsg_put(b, k, v); b->at[++b->n] = v; return v; }
#define blobmsg_open_array(b, k) blobmsg_open(b, k, json_object_new_array())
#define blobmsg_open_table(b, k) blobmsg_open(b, k, json_object_new_object())
#define blobmsg_close_array(b, c) ((void)(c), (b)->n--)
#define blobmsg_close_table(b, c) ((void)(c), (b)->n--)
#define blobmsg_add_string(b, k, v) blobmsg_put(b, k, json_object_new_string(v))
#define blobmsg_add_u32(b, k, v) blobmsg_put(b, k, json_object_new_int((int32_t)(uint32_t)(v)))
#define blobmsg_add_u64(b, k, v) blobmsg_put(b, k, json_object_new_int64((int64_t)(v)))
#define blobmsg_add_u8(b, k, v) blobmsg_put(b, k, json_object_new_boolean(v))

#define blob_data(a) ((void *)(a))
#define blob_len(a) ((void)(a), 1)
#define blobmsg_data_len(a) ((void)(a), 1)

static inline int blobmsg_type(struct blob_attr *a)
{
	switch (json_object_get_type(J(a))) {
	case json_type_array:   return BLOBMSG_TYPE_ARRAY;
	case json_type_object:  return BLOBMSG_TYPE_TABLE;
	case json_type_string:  return BLOBMSG_TYPE_STRING;
	case json_type_int:     return BLOBMSG_TYPE_INT32;
	case json_type_boolean: return BLOBMSG_TYPE_BOOL;
	default:                return BLOBMSG_TYPE_UNSPEC;
	}
}
static inline int blobmsg_parse(const struct blobmsg_policy *p, int n, struct blob_attr **tb, void *d, int l)
{
	(void)l;
	for (int i = 0; i < n; i++) {
		json_object *v = NULL;
		json_object_object_get_ex(J(d), p[i].name, &v);
		tb[i] = v && blobmsg_type((struct blob_attr *)v) == p[i].type ? (struct blob_attr *)v : NULL;
	}
	return 0;
}
#define blobmsg_get_string(a) ((char *)json_object_get_string(J(a)))
#define blobmsg_get_u32(a) ((uint32_t)json_object_get_int64(J(a)))
#define blobmsg_get_bool(a) ((bool)json_object_get_boolean(J(a)))
#define blobmsg_for_each_attr(pos, attr, rem) \
	for ((rem) = 0; (size_t)(rem) < json_object_array_length(J(attr)) && \
	     ((pos) = (struct blob_attr *)json_object_array_get_idx(J(attr), (rem))); (rem)++)
