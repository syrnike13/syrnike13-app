// Copyright 2023 LiveKit, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/twitchtv/twirp"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	"github.com/livekit/protocol/rpc"
	"github.com/livekit/protocol/rpc/rpcfakes"
	"github.com/livekit/psrpc"

	"github.com/syrnike13/livekit-server/pkg/config"
	"github.com/syrnike13/livekit-server/pkg/routing/routingfakes"
	"github.com/syrnike13/livekit-server/pkg/service"
	"github.com/syrnike13/livekit-server/pkg/service/servicefakes"
)

func TestDeleteRoom(t *testing.T) {
	t.Run("missing permissions", func(t *testing.T) {
		svc := newTestRoomService(config.LimitConfig{})
		grant := &auth.ClaimGrants{
			Video: &auth.VideoGrant{},
		}
		ctx := service.WithGrants(context.Background(), grant, "")
		_, err := svc.DeleteRoom(ctx, &livekit.DeleteRoomRequest{
			Room: "testroom",
		})
		require.Error(t, err)
	})
}

func TestMetaDataLimits(t *testing.T) {
	t.Run("metadata exceed limits", func(t *testing.T) {
		svc := newTestRoomService(config.LimitConfig{MaxMetadataSize: 5})
		grant := &auth.ClaimGrants{
			Video: &auth.VideoGrant{},
		}
		ctx := service.WithGrants(context.Background(), grant, "")
		_, err := svc.UpdateParticipant(ctx, &livekit.UpdateParticipantRequest{
			Room:     "testroom",
			Identity: "123",
			Metadata: "abcdefg",
		})
		terr, ok := err.(twirp.Error)
		require.True(t, ok)
		require.Equal(t, twirp.InvalidArgument, terr.Code())

		_, err = svc.UpdateRoomMetadata(ctx, &livekit.UpdateRoomMetadataRequest{
			Room:     "testroom",
			Metadata: "abcdefg",
		})
		terr, ok = err.(twirp.Error)
		require.True(t, ok)
		require.Equal(t, twirp.InvalidArgument, terr.Code())
	})

	notExceedsLimitsSvc := map[string]*TestRoomService{
		"metadata exceeds limits": newTestRoomService(config.LimitConfig{MaxMetadataSize: 5}),
		"metadata no limits":      newTestRoomService(config.LimitConfig{}), // no limits
	}

	for n, s := range notExceedsLimitsSvc {
		svc := s
		t.Run(n, func(t *testing.T) {
			grant := &auth.ClaimGrants{
				Video: &auth.VideoGrant{},
			}
			ctx := service.WithGrants(context.Background(), grant, "")
			_, err := svc.UpdateParticipant(ctx, &livekit.UpdateParticipantRequest{
				Room:     "testroom",
				Identity: "123",
				Metadata: "abc",
			})
			terr, ok := err.(twirp.Error)
			require.True(t, ok)
			require.NotEqual(t, twirp.InvalidArgument, terr.Code())

			_, err = svc.UpdateRoomMetadata(ctx, &livekit.UpdateRoomMetadataRequest{
				Room:     "testroom",
				Metadata: "abc",
			})
			terr, ok = err.(twirp.Error)
			require.True(t, ok)
			require.NotEqual(t, twirp.InvalidArgument, terr.Code())
		})

	}
}

func TestRemoveParticipantClearsStaleStoreEntry(t *testing.T) {
	ctx := service.WithGrants(context.Background(), &auth.ClaimGrants{
		Video: &auth.VideoGrant{
			Room:      "testroom",
			RoomAdmin: true,
		},
	}, "")

	newSvc := func(roomClient *rpcfakes.FakeTypedRoomClient, participantClient *rpcfakes.FakeTypedParticipantClient) (*service.RoomService, *service.LocalStore) {
		store := service.NewLocalStore()
		require.NoError(t, store.StoreRoom(ctx, &livekit.Room{Name: "testroom"}, nil))
		require.NoError(t, store.StoreParticipant(ctx, "testroom", &livekit.ParticipantInfo{Identity: "zombie"}))

		router := &routingfakes.FakeRouter{}
		router.GetNodeForRoomReturns(&livekit.Node{
			Id:    "node-1",
			Stats: &livekit.NodeStats{UpdatedAt: time.Now().Unix()},
		}, nil)

		svc, err := service.NewRoomService(
			config.LimitConfig{},
			config.APIConfig{ExecutionTimeout: 2},
			router,
			&servicefakes.FakeRoomAllocator{},
			store,
			nil,
			rpc.NewTopicFormatter(),
			roomClient,
			participantClient,
		)
		require.NoError(t, err)
		return svc, store
	}

	t.Run("deletes zombie participant from store when absent in live room", func(t *testing.T) {
		roomClient := &rpcfakes.FakeTypedRoomClient{}
		roomClient.GetParticipantReturns(nil, service.ErrParticipantNotFound)
		participantClient := &rpcfakes.FakeTypedParticipantClient{}
		participantClient.RemoveParticipantReturns(nil, psrpc.ErrNoResponse)

		svc, store := newSvc(roomClient, participantClient)
		_, err := svc.RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
			Room:     "testroom",
			Identity: "zombie",
		})
		require.ErrorIs(t, err, service.ErrParticipantNotFound)

		found, err := store.HasParticipant(ctx, "testroom", "zombie")
		require.NoError(t, err)
		require.False(t, found)
	})

	t.Run("keeps participant in store when live room still reports them", func(t *testing.T) {
		roomClient := &rpcfakes.FakeTypedRoomClient{}
		roomClient.GetParticipantReturns(&livekit.ParticipantInfo{Identity: "zombie"}, nil)
		participantClient := &rpcfakes.FakeTypedParticipantClient{}
		participantClient.RemoveParticipantReturns(nil, psrpc.ErrNoResponse)

		svc, store := newSvc(roomClient, participantClient)
		_, err := svc.RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
			Room:     "testroom",
			Identity: "zombie",
		})
		require.ErrorIs(t, err, psrpc.ErrNoResponse)

		found, err := store.HasParticipant(ctx, "testroom", "zombie")
		require.NoError(t, err)
		require.True(t, found)
	})
}

func newTestRoomService(limitConf config.LimitConfig) *TestRoomService {
	router := &routingfakes.FakeRouter{}
	allocator := &servicefakes.FakeRoomAllocator{}
	store := &servicefakes.FakeServiceStore{}
	svc, err := service.NewRoomService(
		limitConf,
		config.APIConfig{ExecutionTimeout: 2},
		router,
		allocator,
		store,
		nil,
		rpc.NewTopicFormatter(),
		&rpcfakes.FakeTypedRoomClient{},
		&rpcfakes.FakeTypedParticipantClient{},
	)
	if err != nil {
		panic(err)
	}
	return &TestRoomService{
		RoomService: *svc,
		router:      router,
		allocator:   allocator,
		store:       store,
	}
}

type TestRoomService struct {
	service.RoomService
	router    *routingfakes.FakeRouter
	allocator *servicefakes.FakeRoomAllocator
	store     *servicefakes.FakeServiceStore
}
